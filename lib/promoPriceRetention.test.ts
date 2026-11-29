import { describe, expect, it } from "vitest";
import { campaignFromSettings, LEGACY_CAMPAIGN, preserveCampaignPrices } from "../scripts/campaign-policy.js";
import { planPriceImport } from "../scripts/promo-price-import.js";
import { priceFor, type PriceType } from "./pricing";

const before = Date.parse("2026-11-12T12:00:00+03:00");
const during = Date.parse("2026-11-29T12:00:00+03:00");
const end = Date.parse("2026-12-01T00:00:00+03:00");
const previous = [
  { priceType: "retail", price: 1200 }, { priceType: "discount", price: 650 },
  { priceType: "wholesale", price: 550 }, { priceType: "big_wholesale", price: 499 },
  { priceType: "promo_retail", price: 299 }, { priceType: "promo_wholesale", price: 199 },
  { priceType: "promo_big_wholesale", price: 199 },
];
const normal = previous.filter(p => !p.priceType.startsWith("promo_"));
const protect = preserveCampaignPrices(LEGACY_CAMPAIGN, during);

describe("1C campaign price retention", () => {
  it("keeps all three promotional prices through a full ordinary-price/stock exchange", () => {
    const result = planPriceImport(previous, normal, { full: true, preserve: protect });
    expect(result).toEqual({ upserts: [], remove: [], retained: 3 });
  });
  it("keeps published campaign prices when 1C sends zero or different promo values", () => {
    const incoming = [
      { priceType: "promo_retail", price: 0 }, { priceType: "promo_wholesale", price: 550 },
      { priceType: "promo_big_wholesale", price: -1 },
    ];
    expect(planPriceImport(previous, incoming, { full: true, preserve: protect })).toEqual({ upserts: [], remove: [], retained: 3 });
  });
  it("captures a new positive promotion without touching ordinary prices", () => {
    expect(planPriceImport(normal, previous, { full: true, preserve: protect }).upserts).toEqual(previous.slice(4));
    expect(planPriceImport([{ priceType: "promo_wholesale", price: 0 }], [{ priceType: "promo_wholesale", price: 199 }], { preserve: true }).upserts).toEqual([{ priceType: "promo_wholesale", price: 199 }]);
  });
  it("still accepts independent ordinary-price changes during a promotion", () => {
    expect(planPriceImport(previous, [{ priceType: "wholesale", price: 560 }], { full: true, preserve: protect })).toMatchObject({ upserts: [{ priceType: "wholesale", price: 560 }], remove: [] });
  });
  it("protects preloaded prices and stops protection at Moscow midnight after November 30", () => {
    expect(preserveCampaignPrices(LEGACY_CAMPAIGN, before)).toBe(true);
    expect(preserveCampaignPrices(LEGACY_CAMPAIGN, end - 1)).toBe(true);
    expect(preserveCampaignPrices(LEGACY_CAMPAIGN, end)).toBe(false);
    expect(planPriceImport(previous, normal, { full: true, preserve: false }).remove).toEqual(["promo_retail", "promo_wholesale", "promo_big_wholesale"]);
  });
  it("does not delete omitted prices from a partial exchange, including outside the campaign", () => {
    expect(planPriceImport(previous, normal, { full: false, preserve: false }).remove).toEqual([]);
  });
  it("uses the same configured pricing window as the website and honors explicit disabling", () => {
    expect(campaignFromSettings({ enabled: false })).toEqual(LEGACY_CAMPAIGN);
    const campaign = campaignFromSettings({ enabled: true, name: "Декабрь", startsAt: "2026-12-10T00:00:00+03:00", endsAt: "2026-12-12T00:00:00+03:00", pricing: { ...LEGACY_CAMPAIGN, usePromoPrices: true } });
    expect(preserveCampaignPrices(campaign, end)).toBe(true);
    expect(preserveCampaignPrices({ ...campaign, enabled: false }, end)).toBe(false);
    expect(preserveCampaignPrices({ ...campaign, usePromoPrices: false }, end)).toBe(false);
  });
  it("uses the saved action prices until the deadline and returns to each ordinary tariff afterwards", () => {
    const p = { retailPrice: 1200, discountPrice: 650, wholesalePrice: 550, bigWholesalePrice: 499,
      promoRetailPrice: 299, promoWholesalePrice: 199, promoBigWholesalePrice: 199 };
    expect((["discount", "wholesale", "big_wholesale", "retail"] as PriceType[]).map(type => priceFor(p, type, end - 1))).toEqual([299, 199, 199, 299]);
    expect((["discount", "wholesale", "big_wholesale", "retail"] as PriceType[]).map(type => priceFor(p, type, end))).toEqual([650, 550, 499, 1200]);
  });
});
