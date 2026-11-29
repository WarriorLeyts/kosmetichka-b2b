/** Shared by the website and the standalone 1C importer. */
export const LEGACY_CAMPAIGN = {
  enabled: true, name: "Светлая пятница + ОПТ", startsAt: "2026-11-13T00:00:00+03:00", endsAt: "2026-12-01T00:00:00+03:00",
  usePromoPrices: true, wholesaleMin: 5000, bigWholesaleMin: 25000,
  discountSteps: [{ from: 40000, percent: 2 }, { from: 100000, percent: 3 }, { from: 300000, percent: 5 }],
};

export function campaignFromSettings(settings) {
  return settings?.pricing ? {
    ...settings.pricing, enabled: settings.enabled, name: settings.name,
    startsAt: settings.startsAt, endsAt: settings.endsAt,
  } : LEGACY_CAMPAIGN;
}

/** Also protect prices loaded before a scheduled promotion starts. */
export function preserveCampaignPrices(campaign, now = Date.now()) {
  if (campaign.enabled === false || campaign.usePromoPrices === false) return false;
  if (!campaign.endsAt) return true;
  const end = Date.parse(campaign.endsAt);
  // A malformed setting must never cause a destructive cleanup of uploaded prices.
  return !Number.isFinite(end) || now < end;
}
