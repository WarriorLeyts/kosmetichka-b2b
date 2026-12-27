import { Prisma, type Customer } from "@prisma/client";
import { prisma } from "./prisma";
import { cardForRetailTransfer } from "./autoLinkCards";
import { cardGivesDiscount } from "./discountCardRule";
import { CARD_PRICE, CARD_PRODUCT_NAME, isCardProduct } from "./cardPurchase";
import { storedBundlePrice } from "./perfumeBundle";
import { getCampaign } from "./campaignSettings";
import { withFlatPrices } from "./utils";
import { priceFor, promotionalPrice } from "./pricing";
import { recalcOrderLoyalty } from "./maxmaOrders";
import { notifyManagerMessage } from "./notify";

export class TransferConflict extends Error {}

export const openOrders = (customerId: number, types = ["wholesale", "big_wholesale"]) => ({
  customerId, status: { in: ["pending", "assembly", "consultation", "no_contact", "approved", "payment"] },
  oneCExportedAt: null, oneCRef: null, oneCStockRef: null,
  OR: [{ priceType: { in: types } }, { priceType: null }],
});

const rub = (n: number) => n.toLocaleString("ru-RU") + " ₽";
export function transferMessage(id: number, before: number, after: number, discount: boolean) {
  const basis = discount ? "по ценам со скидочной картой" : "по розничным ценам";
  const amount = before === after ? "Сумма осталась прежней — " + rub(after) + "."
    : "Сумма изменилась с " + rub(before) + " до " + rub(after) + ".";
  return `Здравствуйте! Заказ №${id} был оформлен по оптовым ценам. После перевода вашего аккаунта на розничное обслуживание мы пересчитали заказ ${basis}. ${amount}`;
}

export async function transferToRetail(current: Customer, data: Prisma.CustomerUpdateInput, priceType: string) {
  const where = openOrders(current.id);
  // Discover the card before writing any prices. Never link an unverified replacement phone.
  const profile = {
    ...current, priceType,
    phone: typeof data.phone === "string" || data.phone === null ? data.phone : current.phone,
    phoneUnverified: data.phoneUnverified === true || current.phoneUnverified,
    isApproved: typeof data.isApproved === "boolean" ? data.isApproved : current.isApproved,
    isActive: typeof data.isActive === "boolean" ? data.isActive : current.isActive,
  };
  const hasOrders = await prisma.order.findFirst({ where, select: { id: true } });
  const card = hasOrders ? await cardForRetailTransfer(profile) : null;
  const campaign = hasOrders ? await getCampaign() : null;
  const messages = await prisma.$transaction(async tx => {
    const saved = await tx.customer.updateMany({
      where: { id: current.id, priceType: current.priceType, updatedAt: current.updatedAt },
      data: { ...data, ...card, priceType, manager: null },
    });
    if (!saved.count) throw new TransferConflict("Данные клиента изменились. Обновите страницу и повторите.");
    const orders = await tx.order.findMany({ where, include: { items: true }, orderBy: { id: "asc" } });
    if (!orders.length) return [];
    if (!card || !campaign) throw new TransferConflict("Появился новый заказ. Повторите перевод.");
    const products = await tx.product.findMany({
      where: { id: { in: [...new Set(orders.flatMap(o => o.items.map(i => i.productId)))] } },
      select: { id: true, guid: true, name: true, universalPromoRetail: true, prices: { select: { priceType: true, price: true } } },
    });
    const byId = new Map(products.map(p => [p.id, withFlatPrices(p, campaign)]));
    const messages = [];
    const now = Date.now();
    for (const order of orders) {
      if (order.oneCSendingAt) throw new TransferConflict(`Заказ №${order.id} передаётся в 1С. Повторите перевод после выгрузки.`);
      const hasPurchase = order.items.some(i => i.productName === CARD_PRODUCT_NAME || (byId.has(i.productId) && isCardProduct(byId.get(i.productId)!)));
      const tier = cardGivesDiscount(card) || hasPurchase ? "discount" : "retail";
      let total = 0;
      for (const item of order.items) {
        const product = byId.get(item.productId);
        const bundle = storedBundlePrice(item);
        const cardLine = item.productName === CARD_PRODUCT_NAME || (product && isCardProduct(product));
        const price = bundle ?? (cardLine ? (item.price === 0 ? 0 : CARD_PRICE) : product ? Math.round(priceFor(product, tier, now, campaign)) : 0);
        if (!Number.isSafeInteger(price) || (price <= 0 && bundle !== 0 && !cardLine))
          throw new TransferConflict(`Заказ №${order.id}: нет розничной цены на «${item.productName}». Перевод не выполнен.`);
        total += price * item.quantity;
        const noApplyBonuses = bundle !== null || !!cardLine || (!!product && promotionalPrice(product, tier, now, campaign) !== null);
        await tx.orderItem.update({ where: { id: item.id }, data: {
          price, total: price * item.quantity, noApplyBonuses, warehouseQty: Prisma.DbNull,
        } });
      }
      await tx.order.update({ where: { id: order.id }, data: {
        priceType, priceTier: tier, total, customerConfirmed: false,
      } });
      await recalcOrderLoyalty(order.id, tx);
      const final = await tx.order.findUniqueOrThrow({ where: { id: order.id }, select: { total: true } });
      const text = transferMessage(order.id, order.total, final.total, tier === "discount");
      await tx.orderMessage.create({ data: { orderId: order.id, source: "customer", isFromPicker: true, automatic: true, text } });
      messages.push({ orderId: order.id, text });
    }
    return messages;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 });
  for (const m of messages) void notifyManagerMessage(m.orderId, m.text);
}
