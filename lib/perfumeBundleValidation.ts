import { PERFUME_BUNDLE_PRODUCTS, perfumeBundleActive } from "./perfumeBundle";
import type { Campaign } from "./campaign";
/** Untrusted role/price/name/eligible-product hints are never used to award a gift. */
export function validatedBundleLines(items: { id: number | string; quantity: number | string; giftBundleId?: unknown; giftRole?: unknown; variantId?: unknown; variantName?: unknown; cardRegistration?: unknown }[], products: Map<number, { guid: string }>, campaign: Campaign, now = Date.now()) {
  const groups = new Map<string, number[]>();
  const out: { giftBundleId?: string; giftRole?: "paid" | "gift" }[] = items.map(() => ({}));
  items.forEach((item, index) => {
    if (item.giftBundleId == null && item.giftRole == null) return;
    if (!perfumeBundleActive(campaign, now)) throw new Error("Акция «1+2 в подарок» завершена. Удалите набор из корзины.");
    const key = item.giftBundleId;
    if (typeof key !== "string" || !/^z26-[a-zA-Z0-9-]{8,48}$/.test(key)) throw new Error("Обновите набор «1+2 в подарок» в корзине.");
    const product = products.get(Number(item.id));
    if (!product || !PERFUME_BUNDLE_PRODUCTS.some(p => p.guid === product.guid) || (!Number.isInteger(Number(item.quantity)) || Number(item.quantity) < 1 || Number(item.quantity) > 9999) || item.variantId != null || item.variantName || item.cardRegistration) throw new Error("В набор «1+2» можно выбрать только три акционных аромата по 30 мл.");
    groups.set(key, [...(groups.get(key) ?? []), index]);
  });
  for (const [giftBundleId, indices] of groups) {
    if (indices.length !== 3) throw new Error("Выберите ровно три аромата для набора «1+2 в подарок».");
    if (indices.some(index => Number(items[index].quantity) !== Number(items[indices[0]].quantity))) throw new Error("Количество покупки и подарков в наборе должно совпадать.");
    indices.forEach((index, slot) => { out[index] = { giftBundleId, giftRole: slot === 0 ? "paid" : "gift" }; });
  }
  return out;
}
