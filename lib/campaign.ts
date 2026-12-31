import { LEGACY_CAMPAIGN as fallbackCampaign } from "../scripts/campaign-policy.js";
/** Serializable pricing policy shared by the server, CMS preview and apps. */
export type Campaign = {
  enabled: boolean;
  name: string;
  startsAt: string | null;
  endsAt: string | null;
  usePromoPrices: boolean;
  sourceVersion?: string;
  wholesaleMin: number;
  bigWholesaleMin: number;
  discountSteps: { from: number; percent: number }[];
  /** Free discount card during this campaign only; merchandise before card repricing must exceed it. */
  freeCardMin?: number | null;
};
/** Compatibility only: preserves the already running promotion until the first publication. */
export const LEGACY_CAMPAIGN: Campaign = fallbackCampaign;
export function campaignActive(c: Campaign, now = Date.now()) {
  return c.enabled && (!c.startsAt || now >= Date.parse(c.startsAt)) && (!c.endsAt || now < Date.parse(c.endsAt));
}
export function campaignPercent(c: Campaign, subtotal: number, now = Date.now()) {
  return campaignActive(c, now) ? Math.max(0, ...c.discountSteps.filter(s => subtotal >= s.from).map(s => s.percent)) : 0;
}
