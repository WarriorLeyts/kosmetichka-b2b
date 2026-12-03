/**
 * @template {{price:number,total:number,quantity:number,giftBundleId?:string|null,giftRole?:string|null,discount?:number|null,bonusDiscount?:number|null}} T
 * @param {T[]} items
 * @returns {T[]}
 */
export function perfumeBundleExportPrices(items) {
  const out = items.map(i => ({ ...i }));
  const groups = new Map();
  out.forEach((line, index) => { if (line.giftBundleId) groups.set(line.giftBundleId, [...(groups.get(line.giftBundleId) || []), index]); });
  const allocate = amount => { const cents = Math.round(Math.max(0, amount) * 100), base = Math.floor(cents / 3), extra = cents % 3; return [0,1,2].map(i => (base + (i < extra ? 1 : 0)) / 100); };
  for (const indices of groups.values()) {
    if (indices.length !== 3) continue;
    const rows = indices.map(i => out[i]), quantity = Number(rows[0].quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || rows.some(r => Number(r.quantity) !== quantity)) continue;
    if (rows.filter(r => r.giftRole === "paid" && Number(r.price) === 999).length !== 1 || rows.filter(r => r.giftRole === "gift" && Number(r.price) === 0).length !== 2) continue;
    const promo = rows.reduce((s,r) => s + Math.min(Math.max(0, Number(r.discount) || 0), Math.max(0, Number(r.total) || 0)), 0);
    const bonus = rows.reduce((s,r) => s + Math.min(Math.max(0, Number(r.bonusDiscount) || 0), Math.max(0, (Number(r.total) || 0) - (Number(r.discount) || 0))), 0);
    const discounts = allocate(promo), combined = allocate(promo + bonus);
    const bonuses = combined.map((amount, i) => Math.round((amount - discounts[i]) * 100) / 100);
    indices.forEach((index, slot) => { out[index] = { ...out[index], price:333, total:333*quantity, discount:discounts[slot], bonusDiscount:bonuses[slot] }; });
  }
  return out;
}
