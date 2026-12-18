import { autoPerfumeBundles } from "./autoPerfumeBundles";
import { PERFUME_BUNDLE_PRODUCTS } from "./perfumeBundle";
import { validatedBundleLines } from "./perfumeBundleValidation";
import { cardPurchaseState, CardAlreadyOrderedError } from "./cardPurchaseState";
import { catalogPhotoWhere } from "@/scripts/catalog-visibility.js";
import { visibleBrandsWhere } from "@/lib/brandVisibility";
import { AssortmentSelectionError } from "./assortmentSelection";
import type { Campaign } from "./campaign";
import { getCampaign } from "./campaignSettings";
import { variantImageUrl } from "./assortment";
import { CARD_PRICE, CARD_PRODUCT_NAME, cardRegistration, isCardProduct } from "./cardPurchase";
import { prisma } from "@/lib/prisma";
import { calculateCart, priceFor, promotionalPrice, type PriceType, type CartPricing } from "@/lib/pricing";
import { customerStock, withFlatPrices } from "@/lib/utils";
import { freeCardOffer, FreeCardUnavailableError } from "./freeCardPromotion";

/** the most pieces of one product in an order line */
export const MAX_LINE_QTY = 9999;

/** Cart line as the site / apps send it to POST /api/orders. */
export type OrderItemInput = {
  id: number | string;
  quantity: number | string;
  giftBundleId?: string;
  giftRole?: string;
  cardRegistration?: { fullName: string; birthDate: string; free?: true };
  variantId?: number;
  variantName?: string | null;
  variantImageUrl?: string | null;
};

/** A cart line priced server-side — the OrderItem data (plus `sku` for MAXMA). */
export type PricedLine = {
  noApplyBonuses?: boolean;
  giftBundleId?: string;
  giftRole?: "paid" | "gift";
  productId: number;
  productName: string;
  barcode: string | null;
  quantity: number;
  price: number;
  total: number;
  variantName: string | null;
  variantImageUrl: string | null;
  /** Product guid (falls back to id) — the SKU MAXMA knows the product by */
  sku: string;
};

/**
 * Prices the cart for a customer exactly like order creation does: price tier by
 * cartPriceTier («Опт» — by the order sum), retail fallback, MOQ / quantity checks.
 * Throws Error with a Russian, customer-facing message on invalid input.
 */
export async function priceOrderItems(
  customer: { id?: number; priceType?: string | null },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  items: any[]
): Promise<PricedLine[]> {
  const order = await priceOrder(customer, items);
  return loyaltyLines(order.lines, order.pricing);
}

/** MAXMA sees what is left after the automatic wholesale discount, so it cannot spend it twice. */
export function loyaltyLines(lines: PricedLine[], pricing: CartPricing): PricedLine[] {
  return lines.map((line, i) => {
    const total = Math.round((line.total - (pricing.discounts[i] ?? 0)) * 100) / 100;
    return { ...line, total, price: total / line.quantity };
  });
}

/** priceOrderItems + the price tier the lines got. */
export async function priceOrder(
  customer: { id?: number; priceType?: string | null },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  items: any[],
  options: { allowPendingCardRegistration?: boolean } = {}
): Promise<{ lines: PricedLine[]; tier: PriceType; pricing: CartPricing; campaign: Campaign; cardOffer: ReturnType<typeof freeCardOffer> }> {
  const campaign = await getCampaign();
  const now = Date.now();
  const productIds: number[] = items.map((item) => Number(item.id));

  const products = await prisma.product.findMany({
    where: { id: { in: productIds }, AND: [await visibleBrandsWhere(customer.id), { OR: [catalogPhotoWhere(), (process.env.LOYALTY_CARD_PRODUCT_GUID ? { guid: process.env.LOYALTY_CARD_PRODUCT_GUID } : { name: { equals: CARD_PRODUCT_NAME, mode: "insensitive" } })] }] },
    include: { prices: true, variants: { include: { image: true } } },
  });

  const productById = new Map(products.map((product) => [product.id, product]));
  items = autoPerfumeBundles(items, campaign, item => { const p = productById.get(Number(item.id)); return !!p && !p.assortmentEnabled && PERFUME_BUNDLE_PRODUCTS.some(offer => offer.guid === p.guid); }, now);
  const bundles = validatedBundleLines(items, productById, campaign, now);
  const cardProducts = products.filter(isCardProduct);
  const cardInputs = items.filter((i) => cardProducts.some((p) => p.id === Number(i.id)));
  if (items.some((i) => i.cardRegistration && !cardInputs.includes(i))) throw new Error("Данные карты переданы для другого товара");
  if (cardInputs.length) {
    if (customer.priceType !== "retail") throw new Error("Оформление карты доступно розничным клиентам без скидочной карты");
    if (cardInputs.length !== 1 || Number(cardInputs[0].quantity) !== 1 || cardInputs[0].variantName) throw new Error("В заказ можно добавить только одну карту");
  }


  // Build flat product representations for effectivePriceType calculation
  let cartForPricing = items.map((item, index) => {
    const product = productById.get(Number(item.id));
    return {
      ...withFlatPrices(product ?? { prices: [] }, campaign, customer.priceType === "franchise"),
      ...(product && isCardProduct(product) ? { retailPrice: CARD_PRICE, discountPrice: CARD_PRICE, wholesalePrice: CARD_PRICE, bigWholesalePrice: CARD_PRICE, regularPrices: { retailPrice: CARD_PRICE, discountPrice: CARD_PRICE, wholesalePrice: CARD_PRICE, bigWholesalePrice: CARD_PRICE }, promoRetailPrice: null, promoDiscountPrice: null, promoWholesalePrice: null, promoBigWholesalePrice: null } : {}),
      ...bundles[index],
      quantity: Math.max(1, Math.floor(Number(item.quantity) || 1)),
    };
  });
  const cardState = await cardPurchaseState(customer);
  const cardOffer = { ...freeCardOffer(cartForPricing, { ...customer, ...cardState }, campaign, now), ...cardState };
  if (cardInputs.length && !cardState.canPurchaseCard) throw new CardAlreadyOrderedError(cardState.cardPurchaseOrderId);
  if (cardInputs.length) {
    const raw = cardInputs[0].cardRegistration;
    if (raw?.free === true && !cardOffer.eligible) throw new FreeCardUnavailableError();
    if (options.allowPendingCardRegistration) {
      if (!raw || typeof raw.fullName !== "string" || typeof raw.birthDate !== "string") throw new Error("Укажите данные владельца карты");
    } else cardRegistration(raw);
    cartForPricing = cartForPricing.map((item, index) => {
      const product = productById.get(Number(items[index].id));
      if (!product || !isCardProduct(product)) return item;
      const price = cardOffer.cardPrice;
      return { ...item, retailPrice: price, discountPrice: price, wholesalePrice: price, bigWholesalePrice: price,
        regularPrices: { retailPrice: price, discountPrice: price, wholesalePrice: price, bigWholesalePrice: price } };
    });
  }

  // «Опт»: the price by the order sum (5 000 / 50 000 ₽); the other types: the customer's own
  const pricing = calculateCart(cartForPricing, cardInputs.length ? { ...customer, priceType: "discount" } : customer, now, campaign);
  const appliedPriceType = pricing.tier;

  const qtyByProduct = new Map<number, number>();
  for (const item of items) {
    const q = Math.floor(Number(item.quantity));
    if (Number.isFinite(q) && q > 0) qtyByProduct.set(Number(item.id), (qtyByProduct.get(Number(item.id)) ?? 0) + q);
  }

  const lines = items.map((item, index) => {
    const product = productById.get(Number(item.id));

    if (!product) {
      throw new Error(`Товар ${item.id} не найден`);
    }

    // as in priceFor(): a missing / zero price falls back — big wholesale → wholesale → retail
    const price = isCardProduct(product) ? cardOffer.cardPrice : priceFor(cartForPricing[index], appliedPriceType, now, campaign);
    if (price <= 0 && appliedPriceType !== "franchise" && !isCardProduct(product) && !bundles[index].giftBundleId) {
      throw new Error(`Цена для товара «${product.name}» не найдена. Обратитесь к менеджеру.`);
    }
    const quantity = Math.floor(Number(item.quantity));

    // Explicit non-positive guard (Number(-1) || 0 returns -1, so must check explicitly)
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error(`Некорректное количество для «${product.name}»`);
    }
    // a typo like 1000000 must not reach the order, 1C and the invoice
    if (quantity > MAX_LINE_QTY) {
      throw new Error(`Слишком большое количество для «${product.name}»: не больше ${MAX_LINE_QTY} шт. в одной позиции`);
    }

    // no more than the customer may take (audit BUG-01): wholesalers — the shop minus its 12 + the
    // warehouse (Product.wholesaleStock), the others — the stock; the same product in several lines
    // (variants) counts together. Unknown stock (null) — not checked, as before.
    const available = customerStock(product.stock, customer.priceType, product.wholesaleStock);
    if (!isCardProduct(product) && available != null) {
      const have = Math.max(0, Math.floor(Number(available)));
      if (have <= 0) throw new Error(`«${product.name}» нет в наличии. Удалите этот товар из корзины.`);
      const wanted = qtyByProduct.get(product.id) ?? quantity;
      if (wanted > have) throw new Error(`«${product.name}»: в наличии ${have} шт. Уменьшите количество в корзине.`);
    }

    const variant = product.assortmentEnabled ? product.variants.find(v =>
      item.variantId != null ? v.id === Number(item.variantId) : v.name === item.variantName
    ) : null;
    if (product.assortmentEnabled && (!variant || !variant.available))
      throw new AssortmentSelectionError(product.id, product.name, item.variantId == null && !item.variantName);

    // MOQ check
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const minQty = (product as any).minOrderQty ?? 1;
    if (!isCardProduct(product) && (product.assortmentEnabled ? qtyByProduct.get(product.id)! : quantity) < minQty) {
      throw new Error(`Минимальное количество для «${product.name}» — ${minQty} шт.`);
    }

    return {
      ...bundles[index],
      ...(promotionalPrice(cartForPricing[index], appliedPriceType, now, campaign) !== null ? { noApplyBonuses: true } : {}),
      productId: product.id,
      productName: isCardProduct(product) ? CARD_PRODUCT_NAME : product.name,
      barcode: product.barcode || null,
      quantity,
      price,
      total: price * quantity,
      variantName: variant?.name ?? item.variantName ?? null,
      variantImageUrl: variant ? variantImageUrl(variant.image.path) : item.variantImageUrl ?? null,
      sku: product.guid || String(product.id),
    };
  });
  return { lines, tier: appliedPriceType, pricing, campaign, cardOffer };
}

/**
 * Order sums from its lines after an edit: the promo discount of a line never exceeds
 * the line total, the bonus discount never exceeds what is left;
 * order total = Σ(line total − line discount − line bonus discount).
 */
export function orderSums(lines: { total: number; discount?: number | null; bonusDiscount?: number | null }[]) {
  let total = 0;
  let discount = 0;
  let bonuses = 0;
  for (const l of lines) {
    const d = Math.min(Math.max(0, l.discount ?? 0), Math.max(0, l.total));
    const b = Math.min(Math.max(0, l.bonusDiscount ?? 0), Math.max(0, l.total - d));
    total += l.total - d - b;
    discount += d;
    bonuses += b;
  }
  return { total, discount, bonuses };
}

