import { prisma } from "./prisma";
import { CARD_PRODUCT_NAME } from "./cardPurchase";
import { cardGivesDiscount } from "./discountCardRule";

type Customer = { id?: number; priceType?: string | null; loyaltyCard?: string | null; maxmaDiscount?: boolean | null };
type Db = Pick<typeof prisma, "order">;
/** An ordered card is not an issued card: block another purchase without granting discount prices. */
export async function cardPurchaseState(customer: Customer, db: Db = prisma, excludeOrderId?: number) {
  if (!["retail", "discount"].includes(customer.priceType ?? "") || cardGivesDiscount(customer)) return { canPurchaseCard: false, cardPurchaseOrderId: null };
  if (!customer.id) return { canPurchaseCard: true, cardPurchaseOrderId: null };
  const previous = await db.order.findFirst({
    where: { customerId: customer.id, status: { not: "cancelled" }, ...(excludeOrderId ? { id: { not: excludeOrderId } } : {}),
      items: { some: { productName: { equals: CARD_PRODUCT_NAME, mode: "insensitive" } } } },
    select: { id: true }, orderBy: { id: "desc" },
  });
  return { canPurchaseCard: !previous, cardPurchaseOrderId: previous?.id ?? null };
}
export class CardAlreadyOrderedError extends Error {
  readonly code = "card_already_ordered";
  constructor(public readonly cardPurchaseOrderId: number | null) {
    super(cardPurchaseOrderId ? `Карта уже заказана в заказе №${cardPurchaseOrderId}. Повторная карта не нужна. Скидочные цены в следующих заказах станут доступны после оформления карты на кассе.` : "Скидочная карта уже есть. Повторное оформление недоступно.");
  }
}
export async function assertCanPurchaseCard(customer: Customer, db: Db = prisma, excludeOrderId?: number) {
  const state = await cardPurchaseState(customer, db, excludeOrderId);
  if (!state.canPurchaseCard) throw new CardAlreadyOrderedError(state.cardPurchaseOrderId);
}
export const cardPurchaseErrorDetails = (e: unknown) => e instanceof CardAlreadyOrderedError ? { code: e.code, cardPurchaseOrderId: e.cardPurchaseOrderId } : {};
