import { refreshPerfumePromoFlags } from "./perfume-promo-policy.js";
import { databasePoolUrl } from "./database-pool.js";
import { brandVisibilityWhere, readHiddenBrands, catalogPhotoWhere, ANGIOPHARM_ID, angiopharmWhere } from "./catalog-visibility.js";
import { originalPerfumeCategories, shopReserve } from "./wholesale-stock-policy.js";
import { becameOrderable, availableForSubscriber } from "./restock-availability.js";
import { recordRestock } from "./record-restock.js";
import { PrismaClient } from "@prisma/client";
import { XMLParser } from "fast-xml-parser";
import nodemailer from "nodemailer";
import fs from "fs";
import nodePath from "path";
import { normalizePriceType } from "./price-types.js";
import { campaignFromSettings, preserveCampaignPrices } from "./campaign-policy.js";
import { planPriceImport, PROMO_SELECTION_KEY, readPromoPriceSelection } from "./promo-price-import.js";
import { loadCategoryCSettings } from "./category-c-settings.js";
import { withPriceImportLock } from "./price-import-lock.js";
import { CONCEPT_GUID, hideMissing, offerTotalStock, offerWarehouseStock, toKopecks, warehouseNames, wholesaleAvailable } from "./onec-helpers.js";
// 1C files: DATA_DIR in production (outside the build), otherwise <cwd>/data/1c
const DATA_1C = process.env.DATA_DIR ? nodePath.join(process.env.DATA_DIR, "1c") : nodePath.join(process.cwd(), "data", "1c");

const prisma = new PrismaClient({ datasourceUrl: databasePoolUrl(process.env.DATABASE_URL, "import") });

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
});

function toArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * «Уведомления» in the app + push to the customer's phones (Expo push → FCM), same as lib/notify.ts
 * on the site. The in-app notification is already committed. Never throws.
 */
async function notifyRestockInApp(items) {
  try {
    const rows = items.map((it) => ({
      customerId: it.customer.id,
      kind: "restock",
      title: "Товар снова в наличии",
      body: `${it.product.name.slice(0, 220)}. Проверьте количество и цену. Это не бронь: товар не резервируется.`,
      link: `/product/${it.product.id}`,
    }));
    if (!rows.length) return;
    // The in-app row and membership timestamp were committed atomically before delivery.

    const tokens = await prisma.pushToken.findMany({
      where: { customerId: { in: [...new Set(rows.map((r) => r.customerId))] } },
      select: { token: true, customerId: true },
    });
    const msgs = [];
    for (const r of rows) {
      for (const t of tokens) {
        if (t.customerId !== r.customerId) continue;
        msgs.push({ to: t.token, title: r.title, body: r.body, data: { link: r.link, kind: "restock" }, sound: "default", channelId: "default", priority: "high" });
      }
    }
    for (let i = 0; i < msgs.length; i += 100) {
      const res = await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(process.env.EXPO_ACCESS_TOKEN ? { Authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` } : {}),
        },
        body: JSON.stringify(msgs.slice(i, i + 100)),
        signal: AbortSignal.timeout(15000),
      }).catch((e) => console.error("[push] restock send failed:", e.message));
      const data = res ? await res.json().catch(() => null) : null;
      const gone = (data?.data ?? []).map((t, k) => (t.details?.error === "DeviceNotRegistered" ? msgs[i + k].to : null)).filter(Boolean);
      if (gone.length) await prisma.pushToken.deleteMany({ where: { token: { in: gone } } });
    }
    console.log(`Уведомления в приложении: ${rows.length}, push: ${msgs.length}`);
  } catch (err) {
    console.error("Уведомления в приложении не отправлены:", err.message);
  }
}

async function sendWishlistNotifications(productIds) {
  if (!productIds.length) return;

  const hidden = await readHiddenBrands(prisma);
  const candidates = await prisma.wishlistItem.findMany({
    where: { productId: { in: productIds }, notified: false,
      product: { ...catalogPhotoWhere(), AND: [brandVisibilityWhere(hidden.filter(id => id !== ANGIOPHARM_ID))] },
      ...(hidden.includes(ANGIOPHARM_ID) ? { OR: [{ product: { NOT: angiopharmWhere() } }, { customer: { angiopharmAccess: true } }] } : {}),
    },
    include: {
      customer: { select: { id: true, email: true, name: true, priceType: true, isActive: true } },
      product:  { select: { id: true, name: true, stock: true, wholesaleStock: true, hidden: true } },
    },
  });

  const items = [];
  for (const item of candidates) {
    if (item.product.hidden || !availableForSubscriber(item.customer, item.product)) continue;
    try { if (await recordRestock(prisma, item)) items.push(item); }
    catch (e) { console.error("Restock persistence failed:", item.id, e.message); }
  }
  if (!items.length) return;

  const transporter = nodemailer.createTransport({
    host: process.env.EMAIL_HOST || "smtp.yandex.ru",
    port: Number(process.env.EMAIL_PORT) || 465,
    secure: Number(process.env.EMAIL_PORT) !== 587,
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
  });

  const from = process.env.EMAIL_FROM || process.env.EMAIL_USER || "noreply@kosmetichka-opt.ru";
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://kosmetichka-opt.ru";


  for (const item of items) {
    if (!item.customer.email) continue;

    const productUrl = `${siteUrl}/product/${item.product.id}`;
    const customerName = item.customer.name || "Покупатель";

    try {
      await transporter.sendMail({
        from,
        to: item.customer.email,
        subject: `Товар «${item.product.name}» снова в наличии`,
        html: `
          <div style="font-family:sans-serif;max-width:560px;margin:0 auto">
            <h2 style="color:#6d28d9">🔔 Товар появился в наличии!</h2>
            <p>Здравствуйте, ${customerName}!</p>
            <p>Вы подписались на уведомление о появлении товара, который снова доступен:</p>
            <p>Это не бронь: товар не резервируется. Проверьте доступное количество и цену при оформлении заказа.</p>
            <div style="border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin:16px 0">
              <b style="font-size:15px">${item.product.name}</b>
            </div>
            <a href="${productUrl}"
               style="display:inline-block;background:linear-gradient(to right,#ec4899,#a855f7,#3b82f6);color:#fff;padding:12px 24px;border-radius:12px;text-decoration:none;font-weight:900;font-size:14px">
              Перейти к товару →
            </a>
            <p style="margin-top:24px;color:#94a3b8;font-size:12px">
              Kosmetichka B2B · ${siteUrl}
            </p>
          </div>
        `,
      });
      console.log(`Уведомление отправлено: ${item.customer.email} — ${item.product.name}`);
    } catch (err) {
      console.error(`Ошибка отправки на ${item.customer.email}:`, err.message);
    }
  }

  // In-app notification + push («Товар появился») — for everyone waiting, with or without e-mail
  await notifyRestockInApp(items);

  console.log(`Поступления сохранены: ${items.length}`);
}

/** productGuid → (warehouseGuid → qty) for the products of this package */
async function loadWarehouseRows(guids) {
  const map = new Map();
  for (let i = 0; i < guids.length; i += 1000) {
    const rows = await prisma.productWarehouseStock.findMany({
      where: { productGuid: { in: guids.slice(i, i + 1000) } },
      select: { productGuid: true, warehouseGuid: true, qty: true },
    });
    for (const r of rows) {
      if (!map.has(r.productGuid)) map.set(r.productGuid, new Map());
      map.get(r.productGuid).set(r.warehouseGuid, r.qty);
    }
  }
  return map;
}

/** Every warehouse the split mentions exists in «Warehouse»; names from offers.xml / import.xml «Склады». */
async function ensureWarehouses(packageData, splits) {
  const names = warehouseNames(packageData);
  try {
    const imp = parser.parse(fs.readFileSync(nodePath.join(DATA_1C, "import.xml"), "utf8"));
    for (const [g, n] of warehouseNames(imp?.КоммерческаяИнформация?.Классификатор)) if (!names.has(g)) names.set(g, n);
  } catch {
    // no import.xml — names from offers.xml only
  }
  const guids = new Set(names.keys());
  for (const s of splits) for (const w of s ?? []) guids.add(w.guid);
  const known = new Map((await prisma.warehouse.findMany({ select: { guid: true, name: true } })).map((w) => [w.guid, w.name]));
  for (const guid of guids) {
    const name = names.get(guid);
    if (!known.has(guid)) {
      await prisma.warehouse.create({ data: { guid, name: name || `Склад ${guid.slice(0, 8)}` } });
    } else if (name && known.get(guid) !== name) {
      await prisma.warehouse.update({ where: { guid }, data: { name } });
    }
  }
  console.log(`Складов в выгрузке: ${guids.size}`);
}

/** Writes only what changed; rows with qty ≤ 0 are not kept. Returns the number of changed rows. */
async function writeWarehouseRows(productGuid, split, had = new Map()) {
  const want = new Map(split.filter((w) => w.qty > 0).map((w) => [w.guid, w.qty]));
  let changed = 0;
  for (const [warehouseGuid, qty] of want) {
    if (had.get(warehouseGuid) === qty) continue;
    await prisma.productWarehouseStock.upsert({
      where: { productGuid_warehouseGuid: { productGuid, warehouseGuid } },
      update: { qty },
      create: { productGuid, warehouseGuid, qty },
    });
    changed++;
  }
  const gone = [...had.keys()].filter((g) => !want.has(g));
  if (gone.length) {
    await prisma.productWarehouseStock.deleteMany({ where: { productGuid, warehouseGuid: { in: gone } } });
    changed += gone.length;
  }
  return changed;
}

async function main() {
  const xml = fs.readFileSync(nodePath.join(DATA_1C, "offers.xml"), "utf8");
  const data = parser.parse(xml);

  const packageData = data.КоммерческаяИнформация.ПакетПредложений;

  const priceTypes = toArray(packageData.ТипыЦен?.ТипЦены);
  const offers = toArray(packageData.Предложения?.Предложение);

  const priceTypeMap = new Map();

  for (const type of priceTypes) {
    priceTypeMap.set(type.Ид, normalizePriceType(type.Наименование));
  }

  console.log("Предложений найдено:", offers.length);

  // Загружаем текущие остатки товаров, у которых есть подписчики в листе ожидания
  const watchedProductIds = await prisma.wishlistItem.findMany({
    where: { notified: false },
    select: { productId: true },
    distinct: ["productId"],
  });
  const watchedIds = new Set(watchedProductIds.map((w) => w.productId));

  const prevStocks = new Map();
  if (watchedIds.size > 0) {
    const products = await prisma.product.findMany({
      where: { id: { in: [...watchedIds] } },
      select: { id: true, stock: true, wholesaleStock: true },
    });
    for (const p of products) {
      prevStocks.set(p.id, { stock: p.stock ?? 0, wholesaleStock: p.wholesaleStock ?? 0 });
    }
  }

  // Остатки по складам (только для сотрудников): склады пакета и их остатки по товарам
  const splits = offers.map((o) => offerWarehouseStock(o));
  // the package carries the split (some offer has warehouses, or it lists «Склады»)
  const anySplit = splits.some(Boolean) || warehouseNames(packageData).size > 0;
  const existingSplit = anySplit ? await loadWarehouseRows(offers.map((o) => o.Ид)) : new Map();
  if (anySplit) await ensureWarehouses(packageData, splits);

  const categoryCSettings = await loadCategoryCSettings(prisma);
  const reserveCategories = originalPerfumeCategories(await prisma.category.findMany({ select: { guid: true, name: true, parentGuid: true } }));
  // Read the same pricing window as the site. A normal exchange must not cancel a running campaign.
  const promoSettings = await prisma.cmsSetting.findUnique({ where: { key: "promo" }, select: { value: true } });
  const campaign = campaignFromSettings(promoSettings?.value);
  const selection = readPromoPriceSelection((await prisma.cmsSetting.findUnique({ where: { key: PROMO_SELECTION_KEY }, select: { value: true } }))?.value);

  // Обрабатываем предложения
  const cameIntoStock = [];
  const full = String(packageData?.СодержитТолькоИзменения ?? "").toLowerCase() === "false";
  let changedWarehouseRows = 0;
  const present = [];
  let changedPrices = 0;
  let retainedCampaignPrices = 0;
  let changedStock = 0;

  for (const [offerIndex, offer] of offers.entries()) {
    const productGuid = offer.Ид;

    const product = await prisma.product.findUnique({
      where: { guid: productGuid },
      select: { id: true, stock: true, wholesaleStock: true, categoryGuid: true, categoryGuid1C: true, categoryCMegaRef: true, prices: { select: { priceType: true, price: true } } },
    });

    if (!product) continue;
    present.push(productGuid);

    // only what changed is written (audit P2-09): same price / stock → no query
    const incomingPrices = [];
    for (const item of toArray(offer.Цены?.Цена)) {
      const priceType = priceTypeMap.get(item.ИдТипаЦены);
      if (!priceType) continue;
      const price = toKopecks(item.ЦенаЗаЕдиницу);
      incomingPrices.push({ priceType, price });
    }
    const plan = planPriceImport(product.prices, incomingPrices, { full, preserve: preserveCampaignPrices(campaign), selection, productGuid });
    retainedCampaignPrices += plan.retained;
    for (const { priceType, price } of plan.upserts) {
      // an old value with a float tail (145.94999…) is rewritten once, rounded
      await prisma.productPrice.upsert({
        where: { productGuid_priceType: { productGuid, priceType } },
        update: { price },
        create: { productGuid, priceType, price },
      });
      changedPrices++;
    }
    // Only after the campaign ends can a full exchange withdraw missing promotional tariffs.
    if (plan.remove.length) {
      const removed = await prisma.productPrice.deleteMany({ where: { productGuid, priceType: { in: plan.remove } } });
      changedPrices += removed.count;
    }

    const split = splits[offerIndex];
    const newStock = offerTotalStock(offer, split);
    // The shop reserve is 0 for original perfume or MEGA Category C December, otherwise 12; warehouses give everything.
    const newWholesale = wholesaleAvailable(newStock, split, undefined, shopReserve(product, reserveCategories, categoryCSettings));
    if (product.stock !== newStock || product.wholesaleStock !== newWholesale) {
      await prisma.product.update({ where: { guid: productGuid }, data: { stock: newStock, wholesaleStock: newWholesale } });
      changedStock++;
    }
    // the package splits the stock, but this offer lists no warehouse → it is nowhere: clear its old split
    const rows = split ?? (anySplit ? [] : null);
    if (rows) changedWarehouseRows += await writeWarehouseRows(productGuid, rows, existingSplit.get(productGuid));

    // Проверяем появился ли товар в наличии
    if (watchedIds.has(product.id)) {
      const previous = prevStocks.get(product.id);
      if (becameOrderable(previous, { stock: newStock, wholesaleStock: newWholesale })) {
        cameIntoStock.push(product.id);
      }
    }
  }

  console.log(`Изменено цен: ${changedPrices}, сохранено акционных цен до конца акции: ${retainedCampaignPrices}, остатков: ${changedStock}` + (anySplit ? `, строк остатков по складам: ${changedWarehouseRows}` : ""));
  // a full upload without the split: the setting was switched off in 1C — the old split is stale
  if (full && !anySplit) {
    try {
      const { count } = await prisma.productWarehouseStock.deleteMany({});
      if (count) console.log(`Остатки по складам не выгружаются (полная выгрузка без складов): удалено строк ${count}`);
    } catch (e) {
      console.error("Остатки по складам не очищены:", e.message);
    }
  }
  // «Со скидкой» filter: the flag follows the «Скидка» prices (one query, only changed rows)
  try {
    const n = await prisma.$executeRaw`UPDATE "Product" p SET "hasDiscount" = d.has FROM (SELECT p2.guid, EXISTS (SELECT 1 FROM "ProductPrice" pp WHERE pp."productGuid" = p2.guid AND pp."priceType" = 'discount') AS has FROM "Product" p2) d WHERE d.guid = p.guid AND p."hasDiscount" <> d.has`;
    if (n) console.log(`Флаг «Со скидкой» обновлён: ${n}`);
  } catch (e) {
    console.error("Флаг «Со скидкой» не обновлён:", e.message);
  }
  // full price list: products 1C no longer offers can't be ordered (see hideMissing)
  if (full) {
    await hideMissing(prisma, present, "остатки");
    // A Concept-only item has zero web stock and is outside hideMissing's scan.
    if (present.length && splits.some(rows => rows?.some(w => w.guid === CONCEPT_GUID))) {
      const current = await prisma.productWarehouseStock.count({ where: { warehouseGuid: CONCEPT_GUID } });
      if (present.length >= current * 0.5) await prisma.productWarehouseStock.deleteMany({
        where: { warehouseGuid: CONCEPT_GUID, productGuid: { notIn: present } },
      });
    }
  }

  console.log("Общая акционная цена парфюма:", JSON.stringify(await refreshPerfumePromoFlags(prisma)));
  console.log("Импорт цен и остатков завершен");

  // Отправляем уведомления
  if (cameIntoStock.length > 0) {
    console.log(`Товаров появилось в наличии: ${cameIntoStock.length}, отправляем уведомления...`);
  }
  // Retry memberships whose previous persistence failed, even if stock stayed positive.
  await sendWishlistNotifications([...watchedIds]);
}

withPriceImportLock(main)
  .catch(error => { console.error(error); process.exitCode = 1; })
  .finally(async () => {
    await prisma.$disconnect();
  });

