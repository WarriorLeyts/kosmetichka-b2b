import { databasePoolUrl } from "./database-pool.js";
import { PrismaClient } from "@prisma/client";
import { XMLParser } from "fast-xml-parser";
import fs from "fs";
import nodePath from "path";
import { fetchCustomers, odataConfigured } from "./onec-odata.js";
import { canonicalGroupName } from "./onec-groups.js";
import { syncManagerGroups, renameStoredManagerGroups } from "./onec-manager-renames.js";
import { counterpartyPhones, counterpartyPhoneIndex } from "./onec-phones.js";
// 1C files: DATA_DIR in production (outside the build), otherwise <cwd>/data/1c
const DATA_1C = process.env.DATA_DIR ? nodePath.join(process.env.DATA_DIR, "1c") : nodePath.join(process.cwd(), "data", "1c");

const prisma = new PrismaClient({ datasourceUrl: databasePoolUrl(process.env.DATABASE_URL, "import") });

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  trimValues: true,
});

function toArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function getValue(item, keys) {
  for (const key of keys) {
    if (item?.[key] !== undefined && item?.[key] !== null) {
      return String(item[key]).trim();
    }
  }

  return "";
}

function normalizePriceType(value) {
  const text = String(value || "").toLowerCase();

  if (text.includes("круп")) return "big_wholesale";
  if (text.includes("опт")) return "wholesale";
  if (text.includes("скид")) return "discount";
  if (text.includes("роз")) return "retail";

  return text || null;
}

// the 8 groups — scripts/onec-groups.js (also offered in an order: «Менеджер 1С»)

async function main() {
  // Do this before the allowlist cleanup: a rename must not unlink the manager's customers.
  const registry = await syncManagerGroups(prisma, process.env, true);
  if (!odataConfigured()) await renameStoredManagerGroups(prisma);
  const groups = registry.folders.map(f => f.name);
  // Source: 1С over OData when it's configured (ODATA_* in .env) — the 1С extension «Выгрузка контрагентов
  // сайт» and customers.xml are not needed then. Without OData — customers.xml as before.
  let customers;
  if (odataConfigured()) {
    customers = await fetchCustomers(groups, process.env, registry.folders.map(f => f.ref).filter(Boolean));
    console.log("Контрагентов из 1С (OData):", customers.length);
  } else {
    const xml = fs.readFileSync(nodePath.join(DATA_1C, "customers.xml"), "utf8");
    const data = parser.parse(xml);
    customers = toArray(data?.Контрагенты?.Контрагент || data?.Customers?.Customer || []);
    console.log("Контрагентов найдено (customers.xml):", customers.length);
  }

  let created = 0;
  let updated = 0;
  let skipped = 0;
  const seen = new Set();
  let otherGroups = 0;

  for (const item of customers) {
    const oneCId = getValue(item, ["Ид", "Id", "ID", "oneCId"]);
    const name = getValue(item, ["Наименование", "Name", "name"]);

    const rawPhone = getValue(item, ["Телефон", "Phone", "phone"]);
    const phones = counterpartyPhones(item.phones, rawPhone, name);
    const phone = phones[0] || null;

    const manager =
      canonicalGroupName(getValue(item, ["Родитель", "Менеджер", "Manager", "manager"]), registry) || null;

    const rawPriceType = getValue(item, [
      "PriceType",
      "ТипЦен",
      "ТипЦены",
      "priceType",
    ]);

    const priceType = normalizePriceType(rawPriceType);

    if (!oneCId || !name) {
      skipped++;
      continue;
    }
    // не из наших групп (другая выгрузка, старые папки) — на сайт не берём
    if (!groups.includes(String(manager || "").trim())) {
      otherGroups++;
      continue;
    }

    seen.add(oneCId);
    const exists = await prisma.oneCCustomer.findUnique({
      where: { oneCId },
    });

    await prisma.oneCCustomer.upsert({
      where: { oneCId },
      update: {
        name,
        phone,
        phones,
        manager,
        priceType,
      },
      create: {
        oneCId,
        name,
        phone,
        phones,
        manager,
        priceType,
      },
    });

    if (exists) {
      updated++;
    } else {
      created++;
    }
  }

  console.log("Импорт контрагентов завершен");
  console.log("Создано:", created);
  console.log("Обновлено:", updated);
  console.log("Пропущено:", skipped);
  if (otherGroups) console.log("Пропущено (не наши группы 1С):", otherGroups);

  // контрагенты не из наших групп, оставшиеся от прежних выгрузок, — убираем сразу
  {
    const foreign = (await prisma.oneCCustomer.findMany({ where: { OR: [{ manager: null }, { manager: { notIn: groups } }] }, select: { oneCId: true } })).map((x) => x.oneCId);
    if (foreign.length > 0) {
      const unlinked = await prisma.customer.updateMany({ where: { oneCId: { in: foreign } }, data: { oneCId: null, manager: null } });
      const removed = await prisma.oneCCustomer.deleteMany({ where: { oneCId: { in: foreign } } });
      console.log("Удалено (не наши группы 1С):", removed.count, "· клиентов сайта отвязано:", unlinked.count);
    }
  }

  // ── Контрагенты, которых в 1С больше нет (удалены, их группа удалена или помечена на удаление) ──
  // 1С присылает customers.xml из нескольких выгрузок, и они немного разные (контрагент есть в одной и
  // нет в другой). Поэтому удаляем только тех, кого НИ ОДНА выгрузка не присылала 3 дня (updatedAt
  // обновляется при каждой встрече в файле). Клиентов сайта, привязанных к ним, отвязываем (ниже по
  // телефону они снова привяжутся, если номер есть у другого контрагента). Защита от битого файла:
  // ничего не удаляем, если в файле подозрительно мало контрагентов.
  const before = await prisma.oneCCustomer.count();
  if (seen.size >= 1000 && seen.size >= before * 0.5) {
    const staleSince = new Date(Date.now() - 3 * 24 * 3600 * 1000);
    const gone = (await prisma.oneCCustomer.findMany({ where: { updatedAt: { lt: staleSince } }, select: { oneCId: true } }))
      .map((x) => x.oneCId)
      .filter((id) => !seen.has(id));
    if (gone.length > 0) {
      const unlinked = await prisma.customer.updateMany({ where: { oneCId: { in: gone } }, data: { oneCId: null, manager: null } });
      const removed = await prisma.oneCCustomer.deleteMany({ where: { oneCId: { in: gone } } });
      console.log("Удалено (нет в 1С 3 дня):", removed.count, "· клиентов сайта отвязано:", unlinked.count);
    }
  } else {
    console.log(`Удаление пропущено: в файле ${seen.size} контрагентов, на сайте ${before} — файл похож на неполный`);
  }

  // ── Синхронизация таблицы Customer с OneCCustomer по телефону ──────────────
  // Ищем клиентов сайта без привязки к 1С (oneCId = null) и связываем их
  // с записями из 1С по совпадению номера телефона.
  console.log("\nСинхронизация Customer ↔ OneCCustomer по телефону...");

  const oneCCustomers = await prisma.oneCCustomer.findMany();
  const index = counterpartyPhoneIndex(oneCCustomers);
  const siteCustomers = await prisma.customer.findMany({ where: { oneCId: null, phoneUnverified: false, phone: { not: null } } });
  let linked = 0;
  let priceUpdated = 0;
  let ambiguous = 0;
  for (const customer of siteCustomers) {
    const matches = index.get(customer.phone);
    if (!matches || matches.size !== 1) { if (matches?.size > 1) ambiguous++; continue; }
    const oc = [...matches.values()][0];
    // A manager already chosen by staff is never silently replaced by a phone match in another group.
    if (customer.manager && customer.manager !== oc.manager) continue;
    const upgrade = oc.priceType === "wholesale" && !["wholesale", "big_wholesale", "franchise"].includes(customer.priceType);
    const result = await prisma.customer.updateMany({
      where: { id: customer.id, priceType: customer.priceType, oneCId: null, phone: customer.phone, phoneUnverified: false, manager: customer.manager },
      data: { oneCId: oc.oneCId, manager: oc.manager, managerAcquisitionEligible: false, isApproved: true, ...(upgrade ? { priceType: "wholesale" } : {}) },
    });
    if (result.count) await prisma.order.updateMany({ where: { customerId: customer.id, status: { in: ["payment", "approved"] }, oneCExportedAt: null }, data: { oneCNextTryAt: null } });
    linked += result.count;
    if (upgrade) priceUpdated += result.count;
  }
  console.log("Неоднозначные телефоны (без автоматической привязки):", ambiguous);

  // менеджер привязанного клиента — группа его контрагента в 1С (номер телефона мог смениться,
  // и сверка по телефону выше его не находит)
  const withLink = await prisma.customer.findMany({ where: { oneCId: { not: null } }, select: { id: true, oneCId: true, manager: true } });
  const groupOf = new Map((await prisma.oneCCustomer.findMany({ where: { oneCId: { in: withLink.map((c) => c.oneCId) } }, select: { oneCId: true, manager: true } })).map((x) => [x.oneCId, x.manager]));
  let managerFixed = 0;
  for (const c of withLink) {
    const m = groupOf.get(c.oneCId);
    if (m && m !== c.manager) {
      await prisma.customer.update({ where: { id: c.id }, data: { manager: m, ...(m ? { managerAcquisitionEligible: false } : {}) } });
      managerFixed++;
    }
  }
  console.log("Клиентов сайта привязано/обновлено:", linked);
  console.log("Менеджер исправлен по группе в 1С у:", managerFixed);
  console.log("Тип цен обновлён у:", priceUpdated);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1; // the admin «Импорт контрагентов» shows the error
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
