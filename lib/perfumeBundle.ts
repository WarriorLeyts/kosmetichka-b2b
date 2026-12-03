/** Snow campaign: any three of these four 30 ml fragrances, including repeats. */
export const PERFUME_BUNDLE_PRICE = 999;
export const PERFUME_BUNDLE_PRODUCTS = [
  { id: 115636, guid: "d13408d8-daad-11f0-a1e4-d45d64282814", name: "Vanilla Blend" },
  { id: 115635, guid: "d13408d6-daad-11f0-a1e4-d45d64282814", name: "Rosemary & Lemon, Neroli" },
  { id: 115634, guid: "d13408d4-daad-11f0-a1e4-d45d64282814", name: "Fictioni" },
  { id: 115633, guid: "d13408d2-daad-11f0-a1e4-d45d64282814", name: "Black Pepper & Vanilla, Amber, Neroli" },
] as const;
export type GiftBundle = { giftBundleId?: string | null; giftRole?: "paid" | "gift" | string | null };
export function perfumeBundleActive(campaign: { enabled: boolean; usePromoPrices: boolean; startsAt: string | null; endsAt: string | null }, now = Date.now()) {
  return campaign.enabled && campaign.usePromoPrices && now >= Date.parse("2026-12-03T00:00:00+03:00") && now < Date.parse("2027-01-01T00:00:00+03:00")
    && (!campaign.startsAt || now >= Date.parse(campaign.startsAt)) && (!campaign.endsAt || now < Date.parse(campaign.endsAt));
}
export function storedBundlePrice(line: GiftBundle): number | null {
  if (!line.giftBundleId) return null;
  return line.giftRole === "paid" ? PERFUME_BUNDLE_PRICE : line.giftRole === "gift" ? 0 : null;
}
/** Checkout must validate the entire group before passing this metadata to pricing. */
export function cartBundlePrice(line: GiftBundle, campaign: Parameters<typeof perfumeBundleActive>[0], now = Date.now()): number | null {
  return perfumeBundleActive(campaign, now) ? storedBundlePrice(line) : null;
}
/** Selecting/removing a bundle line always removes all three; never leave free orphan gifts. */
export function expandBundleRemovals<T extends { id: number; giftBundleId?: string | null }>(lines: T[], removeIds: number[]): number[] {
  const removed = new Set(removeIds);
  const groups = new Set(lines.filter(i => removed.has(i.id) && i.giftBundleId).map(i => i.giftBundleId));
  return [...new Set([...removeIds, ...lines.filter(i => i.giftBundleId && groups.has(i.giftBundleId)).map(i => i.id)])];
}
