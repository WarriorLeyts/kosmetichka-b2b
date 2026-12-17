// Helpers of the 1C import scripts (import-catalog.js, import-prices.js); no database client of their own.

/** 1C price → roubles with at most 2 decimals: 145.95, never 145.94999999999998 (audit P2-07) */
export function toKopecks(value) {
  const n = Number(value || 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

/** 1C marks a product deleted: <Статус>Удален</Статус> or ПометкаУдаления=true (CommerceML 2.0x) */
export function isDeletedIn1C(product) {
  const status = String(product?.Статус ?? product?.["@_Статус"] ?? "").trim().toLowerCase();
  const mark = String(product?.ПометкаУдаления ?? "").trim().toLowerCase();
  return status === "удален" || status === "удалён" || mark === "true";
}

// ── Stock per warehouse («Разбивать остатки по складам» in the 1C integration) ──────────────────
// Staff only: customers see Product.stock (the total), the split goes to ProductWarehouseStock.

function arr(v) {
  if (v === undefined || v === null || v === "") return [];
  return Array.isArray(v) ? v : [v];
}

function num(v) {
  const n = Number(String(v ?? "").replace(",", ".").replace(/\s/g, ""));
  return Number.isFinite(n) ? n : 0;
}

/** guid → name of the warehouses listed in a package («Склады» of ПакетПредложений or Классификатор). */
export function warehouseNames(node) {
  const names = new Map();
  for (const w of arr(node?.Склады?.Склад)) {
    const guid = String(w?.Ид ?? "").trim();
    if (guid) names.set(guid, String(w?.Наименование ?? "").trim() || guid);
  }
  return names;
}

/**
 * Stock of one offer per warehouse → [{ guid, qty }] (qty summed if a warehouse repeats), or null when
 * the offer carries no split (the setting is off). Both CommerceML forms:
 *   2.08: <Склад ИдСклада="…" КоличествоНаСкладе="5"/>
 *   2.10: <Остатки><Остаток><Склад><Ид>…</Ид><Количество>5</Количество></Склад></Остаток></Остатки>
 */
export function offerWarehouseStock(offer) {
  const byGuid = new Map();
  let seen = false;
  const add = (guid, qty) => {
    const g = String(guid ?? "").trim();
    if (!g) return;
    seen = true;
    byGuid.set(g, (byGuid.get(g) ?? 0) + num(qty));
  };
  for (const w of arr(offer?.Склад)) {
    if (typeof w !== "object") continue;
    add(w.ИдСклада ?? w.Ид, w.КоличествоНаСкладе ?? w.Количество);
  }
  for (const r of arr(offer?.Остатки?.Остаток)) {
    for (const w of arr(r?.Склад)) {
      if (typeof w !== "object") continue;
      add(w.Ид ?? w.ИдСклада, w.Количество ?? w.КоличествоНаСкладе);
    }
  }
  if (!seen) return null;
  return [...byGuid].map(([guid, qty]) => ({ guid, qty }));
}

/**
 * Total stock of an offer (what customers see): <Количество> as before; when 1C sends only the split,
 * the sum over the warehouses.
 */
/** «1. Мега Косметичка» — the shop: at least 12 of each product stay on its shelves for wholesalers */
// Concept inventory is retained for its sellers only.
export const CONCEPT_GUID = "e45cb18f-a06b-11f1-b227-10ffe0cbb38c";
export const SHOP_WAREHOUSE_GUID = process.env.ONEC_SHOP_WAREHOUSE || "bd887c46-1148-11f1-80cf-10ffe0cbb38c";
export const WHOLESALE_SHOP_KEEP = 12;

/**
 * What a wholesaler may order (owner, 2026-11-09): the shop's stock minus the 12 it keeps, plus everything
 * on the other warehouses («0. Склад»). Original perfume passes shopKeep=0.
 * Without the split the whole stock counts as the shop's.
 */
export function wholesaleAvailable(total, split, shopGuid = SHOP_WAREHOUSE_GUID, shopKeep = WHOLESALE_SHOP_KEEP) {
  const free = (q) => Math.max(0, Math.floor(q) - shopKeep);
  if (!split) return free(Number(total) || 0);
  let shop = 0;
  let other = 0;
  for (const w of split) {
    if (w.guid === CONCEPT_GUID) continue;
    if (w.guid === shopGuid) shop += Math.max(0, w.qty);
    else other += Math.max(0, w.qty);
  }
  return free(shop) + Math.floor(other);
}

export function offerTotalStock(offer, split) {
  if (split?.some(w => w.guid === CONCEPT_GUID)) {
    return split.reduce((sum,w) => sum + (w.guid === CONCEPT_GUID ? 0 : Math.max(0,w.qty)), 0);
  }
  const q = offer?.Количество;
  if (q !== undefined && q !== null && q !== "" && typeof q !== "object") return num(q);
  if (split) return split.reduce((s, w) => s + Math.max(0, w.qty), 0);
  return 0;
}
