import { campaignActive, type Campaign } from "./campaign";
import { CARD_PRICE, isCardProduct } from "./cardPurchase";
import { cardGivesDiscount } from "./discountCardRule";
import { priceFor } from "./pricing";

type CardCustomer = { canPurchaseCard?: boolean; priceType?: string | null; loyaltyCard?: string | null; maxmaDiscount?: boolean | null };
type CardGoods = { name?: string; guid?: string | null; quantity: number | string; [key: string]: unknown };

/** Use the merchandise's current retail prices, never the post-card total or the card itself. */
export function freeCardOffer(items: CardGoods[], customer: CardCustomer | null, campaign: Campaign, now = Date.now()) {
  const threshold = Number(campaign.freeCardMin ?? 0);
  const active = Number.isFinite(threshold) && threshold > 0 && campaignActive(campaign, now);
  const qualifyingSubtotal = items.reduce((sum, item) => {
    const quantity = Number(item.quantity);
    return isCardProduct(item) || !Number.isInteger(quantity) || quantity <= 0 ? sum : sum + priceFor(item, "retail", now, campaign) * quantity;
  }, 0);
  const eligible = active && !!customer && ["retail", "discount"].includes(customer.priceType ?? "")
    && customer.canPurchaseCard !== false && !cardGivesDiscount(customer) && qualifyingSubtotal > threshold;
  return { eligible, threshold: active ? threshold : null, qualifyingSubtotal, cardPrice: eligible ? 0 : CARD_PRICE, endsAt: active ? campaign.endsAt : null };
}

export class FreeCardUnavailableError extends Error {
  readonly code = "free_card_unavailable";
  constructor() { super("Условия бесплатной карты изменились. Обновите корзину: уберите карту или добавьте товары до нужной суммы. Платная карта автоматически не добавляется."); }
}
export const freeCardErrorDetails = (error: unknown) => error instanceof FreeCardUnavailableError ? { code: error.code } : {};
