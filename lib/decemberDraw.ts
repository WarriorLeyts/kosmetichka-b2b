import { campaignActive, type Campaign } from "./campaign";
export const DECEMBER_DRAW_ID = "mega-december-2026";
export const DECEMBER_DRAW_START = "2026-12-01T00:00:00+03:00";
export const DECEMBER_DRAW_END = "2027-01-01T00:00:00+03:00";
/** Capture at checkout, before card repricing. A later catalogue update cannot change participation. */
export function decemberDrawParticipation(priceType: string | null | undefined, qualifyingSubtotal: number, campaign: Campaign, now = Date.now()) {
  return ["retail", "discount"].includes(priceType ?? "") && Number.isFinite(qualifyingSubtotal) && qualifyingSubtotal >= 3990
    && now >= Date.parse(DECEMBER_DRAW_START) && now < Date.parse(DECEMBER_DRAW_END) && campaignActive(campaign, now)
    ? { campaignId: DECEMBER_DRAW_ID, qualifyingSubtotal, startsAt: DECEMBER_DRAW_START, endsAt: DECEMBER_DRAW_END, minPurchase: 3990 } : null;
}
export function decemberDrawForOrder(raw: unknown, status: string, now = Date.now()) {
  if (!raw || typeof raw !== "object" || status === "cancelled" || now >= Date.parse(DECEMBER_DRAW_END)) return null;
  const data = raw as Record<string, unknown>;
  if (data.campaignId !== DECEMBER_DRAW_ID || typeof data.qualifyingSubtotal !== "number" || data.qualifyingSubtotal < 3990) return null;
  return { campaignId: DECEMBER_DRAW_ID, qualifyingSubtotal: data.qualifyingSubtotal, minPurchase: 3990, endsAt: DECEMBER_DRAW_END };
}
