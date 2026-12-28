import { odataAll, odataConfigured, odataGet } from "./onec-odata.js";
import { SHOP_WAREHOUSE_GUID, CONCEPT_GUID, wholesaleAvailable } from "./onec-helpers.js";
import { originalPerfumeCategories, shopReserve } from "./wholesale-stock-policy.js";
import { loadCategoryCSettings } from "./category-c-settings.js";

const main = process.env.ONEC_STOCK_WAREHOUSE || "a5ecdd7f-0fca-11f1-a212-d45d64282814";
const warehouses = [main, SHOP_WAREHOUSE_GUID, CONCEPT_GUID];
const balance = "AccumulationRegister_ЗапасыНаСкладах/Balance(Dimensions='Номенклатура,СтруктурнаяЕдиница')";
const select = {
  guid: true, stock: true, wholesaleStock: true, updatedAt: true,
  categoryGuid: true, categoryGuid1C: true, categoryCMegaRef: true,
  warehouseStock: { select: { warehouseGuid: true, qty: true } },
};

function indexRows(rows) {
  const byProduct = new Map();
  for (const row of rows) {
    const id = row.Номенклатура_Key, guid = row.СтруктурнаяЕдиница_Key;
    const qty = Number(row.КоличествоBalance);
    if (!id || !guid || row.КоличествоBalance == null || !Number.isFinite(qty)) throw Error("Некорректные остатки 1С");
    if (!warehouses.includes(guid) || qty <= 0) continue;
    if (!byProduct.has(id)) byProduct.set(id, []);
    byProduct.get(id).push({ guid, qty });
  }
  return byProduct;
}

const total = split => split.reduce((sum, w) => w.guid === CONCEPT_GUID ? sum : sum + w.qty, 0);

// Balance omits zero rows. Include a known positive control in each small
// filtered query so a broken or ignored filter cannot confirm a zero.
async function confirmZeros(ids, splits) {
  const control = [...splits].find(([, rows]) => total(rows) > 0)?.[0];
  if (!control) throw Error("Нет контрольного остатка 1С");
  for (let i = 0; i < ids.length; i += 3) {
    const group = ids.slice(i, i + 3);
    const keys = [control, ...group];
    const rows = await odataGet(balance, {
      $filter: keys.map(id => "Номенклатура_Key eq guid'" + id + "'").join(" or "), $top: 1000,
    });
    const checked = indexRows(rows);
    if (rows.length >= 1000 || rows.some(r => !keys.includes(r.Номенклатура_Key)) ||
        !total(checked.get(control) ?? [])) throw Error("Не подтверждены нулевые остатки");
    for (const id of group) splits.set(id, checked.get(id) ?? []);
  }
}

// Called under the price import lock. Never create cards or change their visibility.
export async function restoreBalances(db, products) {
  if (!odataConfigured() || new Set(warehouses).size !== 3) throw Error("Проверьте подключение к 1С и склады");
  const meta = await odataAll("Catalog_Номенклатура", {
    $filter: "IsFolder eq false",
    $select: "Ref_Key,ТипНоменклатуры,Недействителен,DeletionMark,ИсключитьИзПрайсЛистов",
  });
  const active = new Set(meta.filter(r => r.ТипНоменклатуры === "Запас" && r.Недействителен === false &&
    r.DeletionMark === false && r.ИсключитьИзПрайсЛистов === false).map(r => r.Ref_Key));
  const eligible = products.filter(p => active.has(p.guid));
  const splits = await readStockReport();
  await confirmZeros(eligible.filter(p => !splits.has(p.guid) || (p.stock > 0 && !total(splits.get(p.guid)))).map(p => p.guid), splits);
  const categories = originalPerfumeCategories(await db.category.findMany({ select: { guid: true, name: true, parentGuid: true } }));
  const policy = await loadCategoryCSettings(db);
  const stats = { checked: eligible.length, skipped: products.length - eligible.length, changed: 0, zero: 0 };
  for (const p of eligible) {
    const split = splits.get(p.guid) ?? [];
    const stock = total(split);
    const wholesaleStock = wholesaleAvailable(stock, split, undefined, shopReserve(p, categories, policy));
    if (!stock) stats.zero++;
    if (stock === p.stock && wholesaleStock === p.wholesaleStock && split.length === p.warehouseStock.length &&
        split.every(w => p.warehouseStock.some(old => old.warehouseGuid === w.guid && old.qty === w.qty))) continue;
    const changed = await db.$transaction(async tx => {
      const result = await tx.product.updateMany({
        where: { guid: p.guid, updatedAt: p.updatedAt, stock: p.stock, wholesaleStock: p.wholesaleStock },
        data: { stock, wholesaleStock },
      });
      if (!result.count) return false;
      await tx.productWarehouseStock.deleteMany({ where: { productGuid: p.guid } });
      if (split.length) await tx.productWarehouseStock.createMany({
        data: split.map(w => ({ productGuid: p.guid, warehouseGuid: w.guid, qty: w.qty })),
      });
      return true;
    });
    if (changed) stats.changed++;
    else stats.skipped++;
  }
  return stats;
}

export async function checkMissing(db, presentGuids, label, verify = restoreBalances) {
  const present = new Set(presentGuids);
  const stocked = await db.product.findMany({
    where: { OR: [{ stock: { gt: 0 } }, { warehouseStock: { some: { warehouseGuid: CONCEPT_GUID } } }] },
    select: { guid: true },
  });
  if (present.size < stocked.length / 2) {
    console.warn("[1c] Неполный файл, пропущенные остатки сохранены:", label);
    return;
  }
  const ids = stocked.map(p => p.guid).filter(id => !present.has(id));
  if (!ids.length) return;
  const missing = await db.product.findMany({ where: { guid: { in: ids } }, select });
  try {
    console.log("[1c] Проверка пропущенных остатков:", label, await verify(db, missing));
  } catch (err) {
    console.error("[1c] Проверка прервана, неподтверждённые остатки сохранены:", label, err.message);
  }
}

export async function readStockReport() {
  const rows = await odataGet(balance, { $top: 100000 });
  if (!rows.length || rows.length >= 100000) throw Error("Неполный отчёт по складам");
  const splits = indexRows(rows);
  for (const guid of warehouses.slice(0, 2)) {
    if (!rows.some(r => r.СтруктурнаяЕдиница_Key === guid && Number(r.КоличествоBalance) > 0))
      throw Error("Нет данных склада в отчёте 1С");
  }
  return splits;
}
