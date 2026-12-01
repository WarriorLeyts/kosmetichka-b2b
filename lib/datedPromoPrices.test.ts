import { describe, expect, it } from "vitest";
import { normalizePriceType } from "../scripts/price-types.js";
import { planPriceImport, readPromoPriceSelection, selectDatedPromoPrices } from "../scripts/promo-price-import.js";
import { priceFor } from "./pricing";
import { withFlatPrices } from "./utils";

const zero = "00000000-0000-0000-0000-000000000000";
const kinds = [{ Ref_Key: "r", Description: "Акция Розница" }, { Ref_Key: "d", Description: "Акция Скидка" }];
const row = (period: string, type = "r", price = 199, product = "product") => ({ Period: period, ВидЦен_Key: type, Цена: price, Номенклатура_Key: product, Характеристика_Key: zero });
const window = { from: "2026-11-29", through: "2026-11-30" };
const campaign = { enabled: true, name: "Декабрь", startsAt: "2026-12-01T00:00:00+03:00", endsAt: "2027-01-01T00:00:00+03:00", usePromoPrices: true, wholesaleMin: 5000, bigWholesaleMin: 25000, discountSteps: [{ from: 300000, percent: 3 }] };
const now = Date.parse("2026-12-10T12:00:00+03:00");

describe("dated 1C promotional snapshot", () => {
  it("includes both complete Moscow dates and rejects earlier/later periods", () => {
    const source = [row("2026-11-28T23:59:59", "r", 1, "old"), row("2026-11-29T00:00:00", "r", 200, "first"), row("2026-11-30T23:59:59", "r", 300, "last"), row("2026-12-01T00:00:00", "r", 1, "future")];
    expect(selectDatedPromoPrices(source, kinds, window).rows.map(r => r.productGuid)).toEqual(["first", "last"]);
  });
  it("takes the latest matching source period, ignores variants/zero prices, and rejects conflicting duplicates", () => {
    expect(selectDatedPromoPrices([row("2026-11-29T00:00:00"), row("2026-11-30T12:00:00", "r", 150), row("2026-11-30T12:00:00", "d", 0), { ...row("2026-11-30T12:00:00", "d"), Характеристика_Key: "shade" }], kinds, window).rows).toEqual([{ productGuid: "product", priceType: "promo_retail", price: 150, period: "2026-11-30T12:00:00" }]);
    expect(() => selectDatedPromoPrices([row("2026-11-30T12:00:00"), row("2026-11-30T12:00:00", "r", 150)], kinds, window)).toThrow("Неоднозначная");
  });
  it("does not let full or partial XML exchanges reintroduce old tariffs or replace selected prices", () => {
    const selection = readPromoPriceSelection(selectDatedPromoPrices([row("2026-11-30T12:00:00", "d", 150)], kinds, window));
    for (const full of [true, false]) {
      const plan = planPriceImport([{ priceType: "promo_retail", price: 99 }, { priceType: "promo_discount", price: 100 }, { priceType: "retail", price: 500 }], [{ priceType: "promo_retail", price: 99 }, { priceType: "promo_discount", price: 1 }, { priceType: "retail", price: 600 }], { selection, productGuid: "product", full, preserve: true });
      expect(plan.upserts).toEqual([{ priceType: "retail", price: 600 }, { priceType: "promo_discount", price: 150 }]);
      expect(plan.remove).toEqual(["promo_retail"]);
      expect(planPriceImport([], [{ priceType: "promo_retail", price: 1 }], { selection, productGuid: "old-product", full }).upserts).toEqual([]);
    }
  });
  it("does not restore unrestricted imports when an empty or malformed selection is configured", () => {
    expect(readPromoPriceSelection(null)).toBeNull();
    expect(planPriceImport([{ priceType: "promo_retail", price: 10 }], [{ priceType: "promo_retail", price: 20 }], { selection: readPromoPriceSelection({ version: 1, ...window, rows: [] }), productGuid: "p" }).remove).toEqual(["promo_retail"]);
    expect(() => readPromoPriceSelection({ version: 1, ...window, rows: [{ productGuid: "p", priceType: "promo_retail", price: 1, period: "2026-11-12T00:00:00" }] })).toThrow();
  });
  it("keeps the dedicated promotional card tariff separate, with legacy retail fallback and ordinary prices after expiry", () => {
    expect(normalizePriceType("Акция Скидка")).toBe("promo_discount");
    const p = withFlatPrices({ prices: [{ priceType: "retail", price: 500 }, { priceType: "discount", price: 450 }, { priceType: "promo_retail", price: 300 }, { priceType: "promo_discount", price: 250 }] }, campaign);
    expect(priceFor(p, "retail", now, campaign)).toBe(300);
    expect(priceFor(p, "discount", now, campaign)).toBe(250);
    expect(priceFor(p, "guest", now, campaign)).toBe(250);
    expect(priceFor(p, "discount", Date.parse(campaign.endsAt), campaign)).toBe(450);
    expect(priceFor({ ...p, promoDiscountPrice: null }, "discount", now, campaign)).toBe(300);
    expect(priceFor({ ...p, franchisePrice: 220, regularPrices: { ...p.regularPrices, franchisePrice: 220 } }, "franchise", now, campaign)).toBe(220);
  });
});
