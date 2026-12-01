import { normalizePriceType } from "./price-types.js";

export const PROMO_PRICE_TYPES = ["promo_retail", "promo_discount", "promo_wholesale", "promo_big_wholesale"];

export const PROMO_SELECTION_KEY = "promo_price_selection";

/** 1C Period is a Moscow wall-clock date, not the site's import/update timestamp. */
export function selectDatedPromoPrices(source, kinds, { from, through }) {
  const typeNames = new Map(kinds.map(kind => [kind.Ref_Key, normalizePriceType(kind.Description)]));
  const selected = new Map();
  for (const row of source) {
    const priceType = typeNames.get(row.ВидЦен_Key);
    const period = String(row.Period ?? "");
    const day = period.slice(0, 10);
    const price = Number(row.Цена);
    if (!PROMO_PRICE_TYPES.includes(priceType) || row.Характеристика_Key !== "00000000-0000-0000-0000-000000000000"
      || !row.Номенклатура_Key || day < from || day > through || !Number.isFinite(price) || price <= 0) continue;
    const key = `${row.Номенклатура_Key}:${priceType}`;
    const previous = selected.get(key);
    if (previous?.period === period && previous.price !== price) throw new Error("Неоднозначная цена 1С в выбранном периоде");
    if (!previous || period > previous.period) selected.set(key, { productGuid: row.Номенклатура_Key, priceType, price, period });
  }
  const result = { version: 1, from, through, rows: [...selected.values()] };
  readPromoPriceSelection(result);
  return result;
}

/** Fail closed: a configured selection must never silently become an unrestricted import. */
export function readPromoPriceSelection(raw) {
  if (raw == null) return null;
  const validDay = day => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
  if (raw.version !== 1 || !Array.isArray(raw.rows) || !validDay(raw.from) || !validDay(raw.through) || raw.from > raw.through)
    throw new Error("Некорректная выборка акционных цен: импорт акционных цен остановлен");
  const products = new Map();
  for (const row of raw.rows) {
    const day = String(row.period ?? "").slice(0, 10);
    if (!row.productGuid || !PROMO_PRICE_TYPES.includes(row.priceType) || day < raw.from || day > raw.through || !Number.isFinite(row.price) || row.price <= 0)
      throw new Error("Цена не соответствует выбранным датам 1С");
    if (!products.has(row.productGuid)) products.set(row.productGuid, new Map());
    const prices = products.get(row.productGuid);
    if (prices.has(row.priceType)) throw new Error("Повтор акционного тарифа в выборке");
    prices.set(row.priceType, row.price);
  }
  return products;
}

/** A published campaign price remains fixed until the campaign ends. Ordinary tariffs remain independent. */
export function planPriceImport(previous, incoming, { full = false, preserve = false, selection = /** @type {Map<string, Map<string, number>> | null} */ (null), productGuid = "" } = {}) {
  if (selection) {
    if (!productGuid) throw new Error("Укажите товар для проверки акционной выборки");
    // XML offers have no source Period. Only the verified 1C snapshot may supply promotional tariffs.
    const ordinary = planPriceImport(previous.filter(p => !PROMO_PRICE_TYPES.includes(p.priceType)), incoming.filter(p => !PROMO_PRICE_TYPES.includes(p.priceType)), { full, preserve: false });
    const wanted = selection.get(productGuid) ?? new Map();
    const had = new Map(previous.map(p => [p.priceType, p.price]));
    for (const [priceType, price] of wanted) if (had.get(priceType) !== price) ordinary.upserts.push({ priceType, price });
    ordinary.remove = PROMO_PRICE_TYPES.filter(type => had.has(type) && !wanted.has(type));
    ordinary.retained = [...wanted.keys()].filter(type => had.get(type) === wanted.get(type)).length;
    return ordinary;
  }
  const had = new Map(previous.map(p => [p.priceType, p.price]));
  const offered = new Map(incoming.map(p => [p.priceType, p.price]));
  const upserts = [];
  let retained = 0;
  for (const [priceType, price] of offered) {
    const old = had.get(priceType);
    if (preserve && PROMO_PRICE_TYPES.includes(priceType) && Number.isFinite(old) && old > 0) {
      if (price !== old) retained++;
      continue;
    }
    if (old !== price) upserts.push({ priceType, price });
  }
  const missing = full ? PROMO_PRICE_TYPES.filter(t => had.has(t) && !offered.has(t)) : [];
  if (preserve) retained += missing.length;
  return { upserts, remove: preserve ? [] : missing, retained };
}
