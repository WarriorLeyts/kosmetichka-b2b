import { LEGACY_CAMPAIGN, type Campaign } from "./campaign";
import type { Prisma } from "@prisma/client";
import { pricingCampaignActive, type PriceType } from "./pricing";

/** The filter and badge use the same active 1C tariffs, even when prices coincide. */
function promotionTypes(type: PriceType, now: number, campaign: Campaign) {
  if (!pricingCampaignActive(now, campaign) || !campaign.usePromoPrices) return [];
  return type === "wholesale" || type === "big_wholesale"
    ? ["promo_retail", "promo_discount", "promo_wholesale", "promo_big_wholesale"]
    : ["promo_retail", "promo_discount"];
}

export function promotionProductsWhere(type: PriceType, now = Date.now(), campaign: Campaign = LEGACY_CAMPAIGN): Prisma.ProductWhereInput {
  const types = promotionTypes(type, now, campaign);
  if (!types.length) return { id: { in: [] } };
  return { prices: { some: { priceType: { in: types }, price: { gt: 0 } } } };
}

export function withPromotionLabel<T extends { labels?: string[] | null; prices?: { priceType: string; price: number }[] }>(
  product: T, type: PriceType, campaign: Campaign, now = Date.now()
): T {
  const types = promotionTypes(type, now, campaign);
  if (!types.length || !product.prices?.some(p => p.price > 0 && types.includes(p.priceType))) return product;
  return { ...product, labels: ["promotion", ...(product.labels ?? []).filter(label => label !== "promotion")] };
}
