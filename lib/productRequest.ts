import { visibleBrandsWhere } from "@/lib/brandVisibility";
import { hasCatalogPhoto, hasCatalogPrice } from "@/scripts/catalog-visibility.js";
import { getCampaign } from "@/lib/campaignSettings";
import { prisma } from "@/lib/prisma";
import { priceFor, resolveCustomerPriceType } from "@/lib/pricing";

/**
 * «Добавить товар» from the customer's order chat: the customer picks a product (and a quantity) in the
 * catalogue, the chat gets a card the manager can add to the order with one tap. The card is built here
 * from the product id — name, photo and price never come from the customer's phone.
 *
 * Message text: {"_t":"product-request","id":12,"name":"…","variantName":"…"|null,"imagePath":"…"|null,"quantity":3,"price":727}
 */
export type ProductRequestCard = {
  _t: "product-request";
  id: number;
  name: string;
  variantName: string | null;
  imagePath: string | null;
  quantity: number;
  price: number;
  /** the manager added it to the order («Добавить в заказ» on the card) */
  added?: boolean;
};

/** order statuses in which the customer can still ask to add a product */
export const PRODUCT_REQUEST_STATUSES = ["pending", "approved", "assembly", "consultation"];

export async function buildProductRequest(
  customer: { id?: number; priceType?: string | null },
  input: { productId: unknown; quantity: unknown; variantName?: unknown },
  ownOrderId?: number
): Promise<ProductRequestCard | { error: string }> {
  const productId = Number(input.productId);
  const quantity = Number(input.quantity);
  if (typeof input.productId === "boolean" || !Number.isSafeInteger(productId) || productId <= 0) return { error: "Товар не найден" };
  if (typeof input.quantity === "boolean" || !Number.isInteger(quantity) || quantity < 1 || quantity > 10000) return { error: "Укажите количество" };

  const product = await prisma.product.findFirst({
    where: { id: productId, hidden: false, AND: [await visibleBrandsWhere(customer.id)] },
    select: {
      id: true,
      name: true,
      universalPromoRetail: true,
      prices: { select: { priceType: true, price: true } },
      images: { select: { path: true }, orderBy: { id: "asc" }, take: 1 },
      variants: { select: { name: true, image: { select: { path: true } } } },
    },
  });
  if (!product) return { error: "Товар не найден" };
  if (!hasCatalogPhoto(product) || !hasCatalogPrice(product)) {
    const existing = ownOrderId ? await prisma.orderItem.findFirst({ where: { orderId: ownOrderId, productId }, select: { id: true } }) : null;
    if (!existing) return { error: "Товар не найден" };
  }

  // a variant (colour, shade) only when the product really has it
  const wanted = typeof input.variantName === "string" ? input.variantName.trim() : "";
  const variant = wanted ? product.variants.find((v) => v.name === wanted) ?? null : null;
  if (wanted && !variant) return { error: "Такого варианта у товара нет" };

  const campaign = await getCampaign();
  const pm = Object.fromEntries(product.prices.map((p) => [p.priceType, Number(p.price)]));
  const price = Math.round(
    priceFor({ universalPromoRetail: product.universalPromoRetail, franchisePrice: pm.franchise ?? pm["франшиза"], retailPrice: pm.retail, discountPrice: pm.discount, wholesalePrice: pm.wholesale, bigWholesalePrice: pm.big_wholesale, promoRetailPrice: pm.promo_retail, promoDiscountPrice: pm.promo_discount, promoWholesalePrice: pm.promo_wholesale, promoBigWholesalePrice: pm.promo_big_wholesale }, resolveCustomerPriceType(customer), Date.now(), campaign)
  );

  return {
    _t: "product-request",
    id: product.id,
    name: product.name,
    variantName: variant?.name ?? null,
    imagePath: variant?.image?.path ?? product.images[0]?.path ?? null,
    quantity,
    price,
  };
}

/** The card of message `messageId` (in order `orderId`) → `added: true`. Other messages are left alone. */
export async function markProductRequestAdded(orderId: number, messageId: number): Promise<boolean> {
  const m = await prisma.orderMessage.findFirst({ where: { id: messageId, orderId }, select: { id: true, text: true } });
  if (!m) return false;
  let card: ProductRequestCard;
  try {
    card = JSON.parse(m.text);
  } catch {
    return false;
  }
  if (!card || card._t !== "product-request" || card.added) return false;
  await prisma.orderMessage.update({ where: { id: m.id }, data: { text: JSON.stringify({ ...card, added: true }) } });
  return true;
}

/** The card of message `messageId` was already added to the order. */
export async function productRequestAdded(orderId: number, messageId: number): Promise<boolean> {
  const m = await prisma.orderMessage.findFirst({ where: { id: messageId, orderId }, select: { text: true } });
  if (!m) return false;
  try {
    const card = JSON.parse(m.text);
    return card?._t === "product-request" && card.added === true;
  } catch {
    return false;
  }
}

/** A customer's text that is (after JSON parsing) a «product-request» card — only the server writes those. */
export function isForgedProductRequest(text: unknown): boolean {
  if (typeof text !== "string" || !text.trim().startsWith("{")) return false;
  try {
    const o = JSON.parse(text);
    return !!o && typeof o === "object" && o._t === "product-request";
  } catch {
    return false;
  }
}

/**
 * What a customer may send to the chat: plain text, or an attachment card ({_t: img | video | file})
 * pointing at a file uploaded to our own /api/uploads/chat/. Any other card (order changes, product
 * cards, product requests) is written only by the site and the staff — a customer's forged one would
 * show up in the staff chat as if it were real.
 */
export function customerChatTextAllowed(text: string): boolean {
  const t = text.trim();
  if (!t.startsWith("{")) return true;
  let o: unknown;
  try {
    o = JSON.parse(t);
  } catch {
    return true; // not JSON — plain text that starts with «{»
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return true;
  const card = o as { _t?: unknown; url?: unknown };
  if (card._t === undefined) return true;
  if (card._t !== "img" && card._t !== "video" && card._t !== "audio" && card._t !== "file") return false;
  return typeof card.url === "string" && /^\/api\/uploads\/chat\/[\w.-]+$/.test(card.url);
}

export type ProductQuestionCard = Omit<ProductRequestCard, "_t" | "quantity"> & { _t: "product-question"; question: string; addedQuantity?: number };
export type ChatProductCard = ProductRequestCard | ProductQuestionCard;

export async function buildProductQuestion(customer: { id?: number; priceType?: string | null }, input: { productId: unknown; question: unknown; variantName?: unknown }, ownOrderId?: number): Promise<ProductQuestionCard | { error: string }> {
  if (typeof input.question !== "string" || !input.question.trim() || input.question.trim().length > 1000) return { error: "Напишите вопрос о товаре — до 1000 символов" };
  const card = await buildProductRequest(customer, { ...input, quantity: 1 }, ownOrderId);
  if ("error" in card) return card;
  return { _t: "product-question", id: card.id, name: card.name, variantName: card.variantName, imagePath: card.imagePath, price: card.price, question: input.question.trim() };
}

/** Only a genuine customer card from this order may be used for an addition or a quoted reply. */
export async function chatProductCard(orderId: number, messageId: number) {
  if (!Number.isSafeInteger(messageId) || messageId <= 0) return null;
  const m = await prisma.orderMessage.findFirst({ where: { id: messageId, orderId, source: "customer", userId: null, isFromPicker: false, automatic: false }, select: { id: true, text: true } });
  if (!m) return null;
  try {
    const card = JSON.parse(m.text) as ChatProductCard;
    if (!["product-request", "product-question"].includes(card?._t) || !Number.isSafeInteger(card.id) || card.id <= 0 || typeof card.name !== "string") return null;
    if (card._t === "product-question" && typeof card.question !== "string") return null;
    return { id: m.id, originalText: m.text, card };
  } catch { return null; }
}

export async function buildProductAnswer(orderId: number, messageId: number, answer: string) {
  const found = await chatProductCard(orderId, messageId);
  if (!found || found.card._t !== "product-question") return null;
  const c = found.card;
  return { _t: "product-answer", replyToMessageId: found.id, product: { id: c.id, name: c.name, variantName: c.variantName, imagePath: c.imagePath }, question: c.question, answer };
}
