export const PROMO_PRICE_TYPES = ["promo_retail", "promo_wholesale", "promo_big_wholesale"];

/** A published campaign price remains fixed until the campaign ends. Ordinary tariffs remain independent. */
export function planPriceImport(previous, incoming, { full = false, preserve = false } = {}) {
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
