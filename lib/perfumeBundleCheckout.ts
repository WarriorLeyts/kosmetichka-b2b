import { prisma } from "./prisma";
import { PERFUME_BUNDLE_PRODUCTS } from "./perfumeBundle";

/** Older installed apps preserve the saved cart but omit gift metadata from checkout.
 * Never silently charge their two gifts as ordinary catalogue merchandise. */
export async function assertBundleCheckoutMetadata(customerId: number, items: { id: number | string; giftBundleId?: unknown }[]) {
  if (items.some(i => i.giftBundleId) || !items.some(i => PERFUME_BUNDLE_PRODUCTS.some(p => p.id === Number(i.id)))) return;
  const cart = await prisma.customerCart.findUnique({ where: { customerId }, select: { items: true } });
  const ids = new Set(items.map(i => Number(i.id)));
  if (Array.isArray(cart?.items) && cart.items.some(raw => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    return typeof raw.giftBundleId === "string" && !!raw.giftBundleId && ids.has(Number(raw.id));
  })) throw new Error("В корзине есть набор «1+2 в подарок». Обновите страницу или приложение: два подарка должны отображаться по 0 ₽.");
}
