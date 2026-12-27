import { Prisma, type Customer } from "@prisma/client";
import { prisma } from "./prisma";
import { getCampaign } from "./campaignSettings";
import { withFlatPrices } from "./utils";
import { calculateCart, priceFor, promotionalPrice } from "./pricing";
import { storedBundlePrice } from "./perfumeBundle";
import { CARD_PRODUCT_NAME, isCardProduct } from "./cardPurchase";
import { managerAcquisitionData } from "./dashboardMetrics";
import { calcLoyalty, setOrderQuery, maxmaConfigured, type PromoLine } from "./maxma";
import { runOrderMaxmaTasks } from "./maxmaQueue";
import { notifyManagerMessage } from "./notify";
import { TransferConflict, openOrders } from "./retailTransfer";
import { type WholesaleRole } from "./roles";

const rub = (n: number) => n.toLocaleString("ru-RU") + " ₽";

// OrderItem stores whole roubles. Round the running amount so that splitting
// a product into variants never changes the rounded order discount.
function wholeDiscounts(values: number[]) {
  let cents = 0;
  return values.map(value => {
    const previous = Math.round(cents / 100);
    cents += Math.round(value * 100);
    return Math.round(cents / 100) - previous;
  });
}

export async function transferToWholesale(current: Customer, data: Prisma.CustomerUpdateInput, priceType: WholesaleRole) {
  const where = openOrders(current.id, ["retail", "discount"]);
  const group = data.manager === undefined ? current.manager : typeof data.manager === "string" ? data.manager : null;
  const campaign = await getCampaign();
  const messages = await prisma.$transaction(async tx => {
    const saved = await tx.customer.updateMany({
      where: { id: current.id, priceType: current.priceType, updatedAt: current.updatedAt },
      data: { ...data, priceType, ...managerAcquisitionData(current, group, priceType) },
    });
    if (!saved.count) throw new TransferConflict("Данные клиента изменились. Обновите страницу и повторите.");
    const orders = await tx.order.findMany({ where, include: { items: { orderBy: { id: "asc" } } }, orderBy: { id: "asc" } });
    if (!orders.length) return [];
    const products = await tx.product.findMany({
      where: { id: { in: [...new Set(orders.flatMap(o => o.items.map(i => i.productId)))] } },
      select: { id: true, guid: true, name: true, universalPromoRetail: true, prices: { select: { priceType: true, price: true } } },
    });
    const byId = new Map(products.map(p => [p.id, withFlatPrices(p, campaign)]));
    const customer = { priceType, phone: data.phone === null || typeof data.phone === "string" ? data.phone : current.phone, loyaltyCard: null };
    const now = Date.now();
    const messages = [];
    for (const order of orders) {
      if (order.oneCSendingAt) throw new TransferConflict(`Заказ №${order.id} передаётся в 1С. Повторите перевод после выгрузки.`);
      const cart = order.items.map(i => {
        const product = byId.get(i.productId);
        const card = i.productName === CARD_PRODUCT_NAME || !!(product && isCardProduct(product));
        const fixed = storedBundlePrice(i) ?? (card ? i.price : null);
        const prices = fixed === null ? product : {
          retailPrice: fixed, discountPrice: fixed, wholesalePrice: fixed, bigWholesalePrice: fixed,
        };
        return { ...prices, quantity: i.quantity, card, fixed, giftBundleId: i.giftBundleId, giftRole: i.giftRole };
      });
      const pricing = calculateCart(cart, customer, now, campaign);
      const campaignDiscounts = wholeDiscounts(pricing.discounts);
      const lines: PromoLine[] = [];
      const rows = order.items.map((item, index) => {
        const row = cart[index];
        const price = row.fixed ?? Math.round(priceFor(row, pricing.tier, now, campaign));
        if (!Number.isSafeInteger(price) || (price <= 0 && row.fixed !== 0))
          throw new TransferConflict(`Заказ №${order.id}: нет цены на «${item.productName}». Перевод не выполнен.`);
        const total = price * item.quantity;
        const net = total - campaignDiscounts[index];
        const noApplyBonuses = row.fixed !== null || promotionalPrice(row, pricing.tier, now, campaign) !== null;
        const line = row.card ? -1 : lines.push({
          sku: byId.get(item.productId)?.guid || String(item.productId), productName: item.productName,
          price: net / item.quantity, total: net, quantity: item.quantity, noApplyBonuses,
        }) - 1;
        return { id: item.id, price, total, noApplyBonuses, line };
      });
      const reserved = order.bonusesApplied > 0 || (order.bonusSpendLimit ?? 0) > 0;
      const sync = !!(reserved || order.bonusesCollected || order.promoCode);
      if (sync && !maxmaConfigured()) throw new TransferConflict("MAXMA недоступна. Повторите перевод позже.");
      const calc = order.promoCode && lines.length ? await calcLoyalty({
        customer, lines, promocode: order.promoCode, applyBonuses: 0, spendAllowed: false,
        ...(reserved ? { reservationOrderId: order.id } : {}),
      }) : null;
      const promo = calc?.promo?.applied && calc.promo.discount > 0 ? calc.promo : null;
      let total = 0, discount = 0;
      for (const [index, row] of rows.entries()) {
        const d = campaignDiscounts[index] + (row.line < 0 ? 0 : promo?.lines[row.line] ?? 0);
        if (!Number.isSafeInteger(d) || d < 0 || d > row.total) throw new TransferConflict("Проверьте скидку по промокоду.");
        total += row.total - d;
        discount += d;
        await tx.orderItem.update({ where: { id: row.id }, data: {
          price: row.price, total: row.total, discount: d, bonusDiscount: 0, noApplyBonuses: row.noApplyBonuses, warehouseQty: Prisma.DbNull,
        } });
      }
      await tx.order.update({ where: { id: order.id }, data: {
        priceType, priceTier: pricing.tier, total, discount, promoCode: promo ? order.promoCode : null,
        bonusSpendLimit: null, bonusesApplied: 0, bonusesCollected: 0, customerConfirmed: false,
      } });
      // Replacing a promo reservation with zero spend releases bonuses. Without
      // an applicable promo, reverse the retail reservation via the durable queue.
      if (sync) await tx.maxmaTask.create({ data: promo ? {
        orderId: order.id, action: "set", payload: setOrderQuery(lines, {
          customer, promocode: order.promoCode, applyBonuses: 0,
        }) as unknown as Prisma.InputJsonValue,
      } : { orderId: order.id, action: "cancel" } });
      const label = pricing.tier === "big_wholesale" ? "Крупный опт" : pricing.tier === "discount" ? "Скидка по сумме заказа" : "Опт";
      const text = `Здравствуйте! После перевода вашего аккаунта с розницы на опт мы пересчитали заказ №${order.id}. Тариф «${label}». Было ${rub(order.total)}, стало ${rub(total)}.`
        + (order.bonusesApplied ? ` Списание бонусов на сумму ${rub(order.bonusesApplied)} снято с заказа. Возврат на карту передан в обработку.` : "")
        + (order.promoCode && !promo ? " Промокод больше не действует для этого заказа." : "");
      await tx.orderMessage.create({ data: { orderId: order.id, source: "customer", isFromPicker: true, automatic: true, text } });
      messages.push({ orderId: order.id, text, sync });
    }
    return messages;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 });
  for (const m of messages) {
    if (m.sync) void runOrderMaxmaTasks(m.orderId);
    void notifyManagerMessage(m.orderId, m.text);
  }
}
