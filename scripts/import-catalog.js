import { refreshPerfumePromoFlags } from "./perfume-promo-policy.js";
import { databasePoolUrl } from "./database-pool.js";
import { persistCategoryCValues } from "./category-c-settings.js";
import { withPriceImportLock } from "./price-import-lock.js";
import { categoryCMegaImport, categoryCMegaValues } from "./category-c.js";
import { refreshWholesaleStock } from "./wholesale-stock-policy.js";
import { PrismaClient } from "@prisma/client";
import { XMLParser } from "fast-xml-parser";
import fs from "fs";
import nodePath from "path";
import { checkMissing } from "./onec-missing-stock.js";
import { isDeletedIn1C } from "./onec-helpers.js";
// 1C files: DATA_DIR in production (outside the build), otherwise <cwd>/data/1c
const DATA_1C = process.env.DATA_DIR ? nodePath.join(process.env.DATA_DIR, "1c") : nodePath.join(process.cwd(), "data", "1c");

const prisma = new PrismaClient({ datasourceUrl: databasePoolUrl(process.env.DATABASE_URL, "import") });

const BRAND_PROPERTY_ID = "bd42a1bd-7e0a-11ee-adf4-a8a15932577b";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
});

function toArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function getBrandGuid(product) {
  const properties = toArray(product.ЗначенияСвойств?.ЗначенияСвойства);
  const brandProp = properties.find((p) => p.Ид === BRAND_PROPERTY_ID);
  const value = brandProp?.Значение ? String(brandProp.Значение) : null;
  // 1С присылает пустую ссылку 00000000-... для товаров без бренда. Такой бренд
  // в справочнике отсутствует, upsert падал по внешнему ключу, и в повторной
  // попытке у товара обнулялась ещё и категория.
  if (!value || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(value)) return null;
  return value;
}

function getRequisite(product, names) {
  const requisites = toArray(product.ЗначенияРеквизитов?.ЗначениеРеквизита);

  const found = requisites.find((r) =>
    names.includes(String(r.Наименование || "").trim())
  );

  return found?.Значение || null;
}

async function importCategories(groups, parentGuid = null) {
  for (const group of toArray(groups)) {
    if (!group?.Ид) continue;

    const guid = String(group.Ид);

    await prisma.category.upsert({
      where: { guid },
      update: {
        name: String(group.Наименование || ""),
        parentGuid,
      },
      create: {
        guid,
        name: String(group.Наименование || ""),
        parentGuid,
      },
    });

    if (group.Группы?.Группа) {
      await importCategories(group.Группы.Группа, guid);
    }
  }
}

async function importBrands(classifier) {
  const properties = toArray(classifier.Свойства?.Свойство);

  const brandProperty = properties.find(
    (property) => property.Ид === BRAND_PROPERTY_ID
  );

  const values = toArray(
    brandProperty?.ВариантыЗначений?.Справочник
  );

  console.log("Брендов найдено:", values.length);

  for (const value of values) {
    if (!value?.ИдЗначения) continue;

    await prisma.brand.upsert({
      where: {
        guid: String(value.ИдЗначения),
      },
      update: {
        name: String(value.Значение || ""),
      },
      create: {
        guid: String(value.ИдЗначения),
        name: String(value.Значение || ""),
      },
    });
  }
}

async function main() {
  const xml = fs.readFileSync(nodePath.join(DATA_1C, "import.xml"), "utf8");
  const data = parser.parse(xml);

  const info = data.КоммерческаяИнформация;
  const classifier = info.Классификатор;
  const catalog = info.Каталог;

  await importCategories(classifier.Группы?.Группа);
  await importBrands(classifier);
  await persistCategoryCValues(prisma, categoryCMegaValues(classifier));

  const products = toArray(catalog.Товары?.Товар);

  console.log("Товаров найдено:", products.length);

  const full = String(catalog?.СодержитТолькоИзменения ?? "").toLowerCase() === "false";
  const deleted = [];
  // описание, исправленное в админ-панели (admin.kosmetichka-opt.ru), 1С больше не перезаписывает
  const manualDescription = new Set(
    (await prisma.product.findMany({ where: { descriptionManual: true }, select: { guid: true } })).map((p) => p.guid)
  );
  // категория / бренд, изменённые в админ-панели: значение из 1С пишем в *1C, сами поля не трогаем
  const manualCat = new Map(
    (await prisma.product.findMany({ where: { OR: [{ categoryManual: true }, { brandManual: true }] }, select: { guid: true, categoryManual: true, brandManual: true } })).map((p) => [p.guid, p])
  );

  for (const product of products) {
    if (isDeletedIn1C(product)) deleted.push(String(product.Ид));
    const categoryGuid =
      product.Категория ||
      product.Группы?.Ид ||
      null;

    const brandGuid = getBrandGuid(product);

    const description1C =
      (product["Описание"] ? String(product["Описание"]).trim() : null) ||
      getRequisite(product, [
        "Описание",
        "Описание товара",
        "Полное описание",
      ]) ||
      null;
    const description = manualDescription.has(String(product.Ид)) ? null : description1C;
    const categoryC = categoryCMegaImport(product, classifier, full);
    const man = manualCat.get(String(product.Ид));
    const cat1C = categoryGuid ? String(categoryGuid) : null;
    const brand1C = brandGuid ? String(brandGuid) : null;

    try {
      await prisma.product.upsert({
        where: {
          guid: String(product.Ид),
        },
        update: {
          article: product.Код ? String(product.Код) : null,
          ...categoryC,
          name: String(product.Наименование || ""),
          // Обновляем описание только если 1С прислала непустое значение
          ...(description !== null ? { description } : {}),
          barcode: String(product.Штрихкод || ""),
          ...(man?.categoryManual ? {} : { categoryGuid: cat1C }),
          ...(man?.brandManual ? {} : { brandGuid: brand1C }),
          categoryGuid1C: cat1C,
          brandGuid1C: brand1C,
        },
        create: {
          guid: String(product.Ид),
          article: product.Код ? String(product.Код) : null,
          ...categoryC,
          name: String(product.Наименование || ""),
          description,
          barcode: String(product.Штрихкод || ""),
          categoryGuid: cat1C,
          brandGuid: brand1C,
          categoryGuid1C: cat1C,
          brandGuid1C: brand1C,
        },
      });
    } catch (err) {
      if (err.code === "P2003") {
        // Категория или бренд не найдены — пробуем без них
        try {
          await prisma.product.upsert({
            where: { guid: String(product.Ид) },
            update: {
              article: product.Код ? String(product.Код) : null,
              ...categoryC,
              name: String(product.Наименование || ""),
              ...(description !== null ? { description } : {}),
              barcode: String(product.Штрихкод || ""),
              ...(man?.categoryManual ? {} : { categoryGuid: null }),
              ...(man?.brandManual ? {} : { brandGuid: null }),
            },
            create: {
              guid: String(product.Ид),
              article: product.Код ? String(product.Код) : null,
              ...categoryC,
              name: String(product.Наименование || ""),
              description,
              barcode: String(product.Штрихкод || ""),
              categoryGuid: null,
              brandGuid: null,
            },
          });
        } catch (e2) {
          console.error("Пропущен товар:", product.Ид, e2.message);
        }
      } else {
        console.error("Пропущен товар:", product.Ид, err.message);
      }
    }
  }

  // deleted in 1C → can't be ordered (stock 0); the product itself and its history stay
  if (deleted.length) {
    await prisma.product.updateMany({ where: { guid: { in: deleted } }, data: { stock: 0, wholesaleStock: 0 } });
    await prisma.productWarehouseStock.deleteMany({ where: { productGuid: { in: deleted } } }).catch(() => {});
    console.log("Удалены в 1С, остаток обнулён:", deleted.length);
  }
  if (full) {
    await withPriceImportLock(() => checkMissing(prisma, products.map(p => String(p.Ид)), "каталог"));
  }

  console.log("Обновление доступного опту остатка:", JSON.stringify(await withPriceImportLock(async () => { const stocks = await refreshWholesaleStock(prisma); await refreshPerfumePromoFlags(prisma); return stocks; })));
  console.log("Импорт категорий, брендов и товаров завершен");
}

main()
  .catch(console.error)
  .finally(async () => {
    await prisma.$disconnect();
  });