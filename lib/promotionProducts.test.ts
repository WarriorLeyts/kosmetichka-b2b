import {describe,expect,it} from "vitest";
import { LEGACY_CAMPAIGN } from "./campaign";
import {promotionProductsWhere, withPromotionLabel} from "./promotionProducts";
const during=Date.parse("2026-11-13T12:00:00+03:00");
describe("promotion-only catalog",()=>{
  it("limits retail and guest catalogs to retail promotions",()=>{
    for(const type of ["guest","retail","discount"] as const)
      expect(promotionProductsWhere(type,during)).toEqual({prices:{some:{priceType:{in:["promo_retail","promo_discount"]},price:{gt:0}}}});
  });
  it("includes each promotional column visible to wholesalers",()=>{
    for(const type of ["wholesale","big_wholesale"] as const)
      expect(promotionProductsWhere(type,during)).toEqual({prices:{some:{priceType:{in:["promo_retail","promo_discount","promo_wholesale","promo_big_wholesale"]},price:{gt:0}}}});
  });
  it("never includes stale promotions outside the Moscow campaign dates",()=>{
    for(const now of [Date.parse("2026-11-12T23:59:59.999+03:00"),Date.parse("2026-12-01T00:00:00+03:00")])
      expect(promotionProductsWhere("wholesale",now)).toEqual({id:{in:[]}});
  });
});

describe("promotion labels", () => {
  const product = { labels: ["back"], prices: [{priceType: "retail", price: 429}, {priceType: "promo_retail", price: 429}] };
  it("marks equal prices once, preserving arrivals and the original record", () => {
    const marked = withPromotionLabel(product, "guest", LEGACY_CAMPAIGN, during);
    expect(withPromotionLabel(marked, "guest", LEGACY_CAMPAIGN, during).labels).toEqual(["promotion", "back"]);
    expect(product.labels).toEqual(["back"]);
  });
  it("respects price visibility and campaign dates", () => {
    const opt = { labels: [], prices: [{priceType: "promo_wholesale", price: 50}] };
    expect(withPromotionLabel(opt, "retail", LEGACY_CAMPAIGN, during)).toBe(opt);
    expect(withPromotionLabel(opt, "wholesale", LEGACY_CAMPAIGN, during).labels).toEqual(["promotion"]);
    expect(withPromotionLabel(product, "guest", LEGACY_CAMPAIGN, 0)).toBe(product);
    expect(withPromotionLabel(product, "guest", {...LEGACY_CAMPAIGN, usePromoPrices: false}, during)).toBe(product);
    for (const price of [0, 100]) {
      const row = { labels: [], prices: [{priceType: price ? "discount" : "promo_discount", price}] };
      expect(withPromotionLabel(row, "discount", LEGACY_CAMPAIGN, during)).toBe(row);
    }
  });
});
