import { beforeEach, expect, it, vi } from "vitest";
import type { Customer } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  card: vi.fn(), notify: vi.fn(), recalc: vi.fn(), transaction: vi.fn(),
  tx: {
    order: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn() },
    product: { findMany: vi.fn() }, customer: { updateMany: vi.fn() },
    orderItem: { update: vi.fn() }, orderMessage: { create: vi.fn() },
  },
}));
vi.mock("./prisma", () => ({ prisma: { ...mocks.tx, $transaction: mocks.transaction } }));
vi.mock("./autoLinkCards", () => ({ cardForRetailTransfer: mocks.card }));
vi.mock("./notify", () => ({ notifyManagerMessage: mocks.notify }));
vi.mock("./maxmaOrders", () => ({ recalcOrderLoyalty: mocks.recalc }));
vi.mock("./campaignSettings", () => ({ getCampaign: async () => ({ enabled: true, usePromoPrices: true }) }));
import { transferToRetail } from "./retailTransfer";

const tx = mocks.tx;
const convert = () => transferToRetail({ id: 8, priceType: "big_wholesale", updatedAt: new Date(1) } as Customer, {}, "retail");
const item = { id: 5, productId: 7, productName: "Крем", price: 100, quantity: 2 };
const order = { id: 1, total: 200, items: [item] };
const prices = [{ priceType: "retail", price: 170 }, { priceType: "discount", price: 140 }];
beforeEach(() => {
  vi.resetAllMocks();
  mocks.transaction.mockImplementation(fn => fn(tx));
  mocks.card.mockResolvedValue({ loyaltyCard: "99", maxmaDiscount: true });
  tx.customer.updateMany.mockResolvedValue({ count: 1 });
  tx.order.findFirst.mockResolvedValue({ id: 1 });
  tx.order.findMany.mockResolvedValue([order]);
  tx.product.findMany.mockResolvedValue([{ id: 7, name: "Крем", prices }]);
  tx.order.findUniqueOrThrow.mockResolvedValue({ total: 270 });
});
it("transfers multiple unexported orders, uses final amount after bonuses and sends one message per order", async () => {
  tx.order.findMany.mockResolvedValue([order, { ...order, id: 2, items: [{ ...item, id: 6 }] }]);
  await convert();
  expect(tx.customer.updateMany.mock.calls[0][0].data).toMatchObject({ priceType: "retail", manager: null, maxmaDiscount: true });
  const where = tx.order.findMany.mock.calls[0][0].where;
  expect(where).toMatchObject({ customerId: 8, oneCExportedAt: null, oneCRef: null, oneCStockRef: null });
  expect(where.status.in).not.toContain("exported");
  expect(where.status.in).not.toContain("cancelled");
  expect(tx.order.update.mock.calls[0][0].data).toMatchObject({ priceTier: "discount", priceType: "retail", total: 280 });
  expect(mocks.recalc).toHaveBeenCalledTimes(2);
  expect(tx.orderMessage.create).toHaveBeenCalledTimes(2);
  expect(tx.orderMessage.create.mock.calls[0][0].data).toMatchObject({ source: "customer", automatic: true, isFromPicker: true, text: expect.stringContaining("270 ₽") });
  expect(mocks.notify).toHaveBeenCalledTimes(2);
});
it("a bonus-only card gives ordinary retail prices", async () => {
  mocks.card.mockResolvedValue({ loyaltyCard: "99", maxmaDiscount: false });
  await convert();
  expect(tx.order.update.mock.calls[0][0].data).toMatchObject({ priceTier: "retail", total: 340 });
});
it("honors shock prices and keeps bundle gifts free", async () => {
  tx.product.findMany.mockResolvedValue([{ id: 7, name: "Крем", universalPromoRetail: true, prices: [...prices, {priceType:"promo_retail",price:90}] }]);
  tx.order.findMany.mockResolvedValue([{...order, items:[item,{...item,id:6,giftBundleId:"g",giftRole:"gift"}]}]);
  await convert();
  expect(tx.orderItem.update.mock.calls.map(([q])=>q.data.price)).toEqual([90,0]);
});
it("stale repeated save cannot send duplicate notifications", async () => {
  tx.customer.updateMany.mockResolvedValue({ count: 0 });
  await expect(convert()).rejects.toThrow();
  expect(tx.orderMessage.create).not.toHaveBeenCalled();
});
it("does not race an export", async () => {
  tx.order.findMany.mockResolvedValue([{...order,oneCSendingAt:new Date()}]);
  await expect(convert()).rejects.toThrow(/1С/);
  expect(tx.order.update).not.toHaveBeenCalled();
});
it("does not notify after a failed loyalty calculation", async () => {
  mocks.recalc.mockRejectedValue(new Error("offline"));
  await expect(convert()).rejects.toThrow();
  expect(mocks.notify).not.toHaveBeenCalled();
  expect(tx.orderMessage.create).not.toHaveBeenCalled();
});
