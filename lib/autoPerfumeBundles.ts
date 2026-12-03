import { perfumeBundleActive } from "./perfumeBundle";
import type { Campaign } from "./campaign";
type Line = { id: number | string; quantity: number | string; giftBundleId?: unknown; giftRole?: unknown; cartKey?: string; variantId?: unknown; variantName?: unknown; cardRegistration?: unknown };
/** Groups only ordinary lines. Already selected packs keep their identities and scents. */
export function autoPerfumeBundles<T extends Line>(items: T[], campaign: Campaign, eligible: (item: T) => boolean, now = Date.now()): T[] {
  if (!perfumeBundleActive(campaign, now)) return items;
  const pool = new Map<number, { template: T; quantity: number }>();
  const candidates = new Set<T>();
  for (const item of items) {
    const quantity = Number(item.quantity);
    if (item.giftBundleId != null || item.giftRole != null || item.variantId != null || item.variantName || item.cardRegistration || !Number.isSafeInteger(quantity) || quantity <= 0 || !eligible(item)) continue;
    candidates.add(item);
    const id = Number(item.id), previous = pool.get(id);
    if (previous) previous.quantity += quantity;
    else pool.set(id, { template: item, quantity });
  }
  const entries = [...pool.values()];
  let remaining = entries.reduce((sum, entry) => sum + entry.quantity, 0);
  if (remaining < 3) return items;
  const out = items.filter(item => !candidates.has(item));
  const used = new Set(items.map(i => i.giftBundleId));
  let sequence = 0;
  while (remaining >= 3) {
    const slots: typeof entries = [];
    const needed = new Map<(typeof entries)[number], number>();
    for (const entry of entries) {
      const take = Math.min(entry.quantity, 3 - slots.length);
      for (let n = 0; n < take; n++) {
        slots.push(entry); needed.set(entry, (needed.get(entry) ?? 0) + 1);
      }
      if (slots.length === 3) break;
    }
    const packs = Math.min(9999, ...[...needed].map(([entry, count]) => Math.floor(entry.quantity / count)));
    let key: string;
    do { key = `z26-auto-${++sequence}-${slots.map(e => e.template.id).join("-")}`; } while (used.has(key));
    used.add(key);
    slots.forEach((entry, slot) => out.push({ ...entry.template, quantity: packs, giftBundleId: key, giftRole: slot === 0 ? "paid" : "gift", ...(entry.template.cartKey ? { cartKey: `${key}-${slot}` } : {}) }));
    for (const [entry, count] of needed) entry.quantity -= packs * count;
    remaining -= packs * 3;
  }
  for (const entry of entries) if (entry.quantity > 0) out.push({ ...entry.template, quantity: entry.quantity });
  return out;
}
