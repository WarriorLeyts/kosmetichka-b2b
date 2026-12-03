import { LEGACY_CAMPAIGN } from "@/lib/campaign";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  order: { findUnique: vi.fn(), update: vi.fn((a: unknown) => a) },
  orderItem: { update: vi.fn((a: unknown) => a) },
  product: { findMany: vi.fn() },
  $transaction: vi.fn(async (ops: unknown[]) => ops),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { orderTier, repriceOrder } from "./orderTier";

// one product: discount 1005, wholesale 727, big 671
const prices = [
  { priceType: "retail", price: 1120 },
  { priceType: "discount", price: 1005 },
  { priceType: "wholesale", price: 727 },
  { priceType: "big_wholesale", price: 671 },
];
const order = (qty: number, extra: object = {}) => ({
  id: 9, priceType: "wholesale", priceTier: "wholesale", customer: { priceType: "wholesale" },
  items: [{ id: 1, productId: 5, quantity: qty, price: 727 }],
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.product.findMany.mockResolvedValue([{ id: 5, prices }]);
});

describe("repriceOrder", () => {
  it("«Опт» falling under 5 000 → every line at the discount price", async () => {
    db.order.findUnique.mockResolvedValue(order(6)); // 6 × 727 = 4 362
    const r = await repriceOrder(9);
    expect(r?.to).toBe("discount");
    expect(r?.text).toContain("скидочной");
    expect(db.orderItem.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { price: 1005, total: 6030 } });
    expect(db.order.update).toHaveBeenCalledWith({ where: { id: 9 }, data: { priceTier: "discount" } });
  });

  it("the same tier → nothing changes", async () => {
    db.order.findUnique.mockResolvedValue(order(7));
    expect(await repriceOrder(9)).toBeNull();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("reaching 50 000 → big wholesale", async () => {
    db.order.findUnique.mockResolvedValue(order(75));
    expect((await repriceOrder(9))?.to).toBe("big_wholesale");
    expect(db.orderItem.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { price: 671, total: 671 * 75 } });
  });

  it("other customer types are never re-priced", async () => {
    db.order.findUnique.mockResolvedValue(order(1, { priceType: "big_wholesale", priceTier: null, customer: { priceType: "big_wholesale" } }));
    expect(await repriceOrder(9)).toBeNull();
    db.order.findUnique.mockResolvedValue(order(1, { priceType: "retail", priceTier: null, customer: { priceType: "retail" } }));
    expect(await repriceOrder(9)).toBeNull();
  });

  it("old orders (no tier saved) count as their customer type", () => {
    expect(orderTier({ priceTier: null, priceType: "wholesale" })).toBe("wholesale");
    expect(orderTier({ priceTier: "discount", priceType: "wholesale" })).toBe("discount");
  });
});

vi.mock("@/lib/campaignSettings", () => ({ getCampaign: async () => LEGACY_CAMPAIGN }));

describe("a purchased card is removed", () => {
 it("restores retail prices and removes cashier issuance instructions", async () => {
  db.order.findUnique.mockResolvedValue(order(2,{priceType:"retail",priceTier:"discount",customer:{priceType:"retail",loyaltyCard:null,maxmaDiscount:false},comment:"Позвонить\nОформить скидочную карту «Косметичка» — 990 ₽. ФИО: Тест Тестов."}));
  expect(await repriceOrder(9)).toMatchObject({from:"discount",to:"retail"});expect(db.orderItem.update).toHaveBeenCalledWith({where:{id:1},data:{price:1120,total:2240}});expect(db.order.update).toHaveBeenCalledWith({where:{id:9},data:{priceTier:"retail",comment:"Позвонить"}});
 });
 it("keeps the customer's existing discount-card tariff but removes issuance instructions",async()=>{
  db.order.findUnique.mockResolvedValue(order(2,{priceType:"retail",priceTier:"discount",customer:{priceType:"retail",loyaltyCard:"123",maxmaDiscount:true},comment:"Оформить скидочную карту «Косметичка» — 990 ₽."}));
  expect(await repriceOrder(9)).toBeNull();expect(db.orderItem.update).not.toHaveBeenCalled();expect(db.order.update).toHaveBeenCalledWith({where:{id:9},data:{comment:null}});
 });
});

it("never turns an accepted free card into a paid card after campaign expiry", async () => {
 db.product.findMany.mockResolvedValue([{ id: 5, prices }, { id: 99, name: "Карта Косметичка", prices: [{ priceType: "retail", price: 990 }] }]);
 db.order.findUnique.mockResolvedValue(order(2, { priceType: "retail", priceTier: "retail", customer: { priceType: "retail" }, items: [{ id: 1, productId: 5, quantity: 2, price: 1120 }, { id: 2, productId: 99, productName: "Карта Косметичка", quantity: 1, price: 0 }] }));
 expect(await repriceOrder(9)).toMatchObject({ to: "discount" });
 expect(db.orderItem.update).toHaveBeenCalledWith({ where: { id: 2 }, data: { price: 0, total: 0 } });
});

it("tier thresholds and repricing use the shared perfume price on an existing order",async()=>{
 const clock=vi.spyOn(Date,"now").mockReturnValue(Date.parse("2026-11-20T12:00:00+03:00"));
 try{db.order.findUnique.mockResolvedValue(order(56,{priceTier:"big_wholesale"}));db.product.findMany.mockImplementationOnce(async({select})=>[{id:5,universalPromoRetail:select.universalPromoRetail===true,prices:[{priceType:"retail",price:1200},{priceType:"discount",price:599},{priceType:"wholesale",price:499},{priceType:"big_wholesale",price:449},{priceType:"promo_retail",price:429}]}]);expect(await repriceOrder(9)).toMatchObject({from:"big_wholesale",to:"wholesale"});expect(db.orderItem.update).toHaveBeenCalledWith({where:{id:1},data:{price:429,total:24024}});}finally{clock.mockRestore();}
});

// A committed bundle survives campaign expiry and a wholesale tariff change.
it("keeps the paid999 and gift0 prices when the wholesale tier changes", async () => {
 const clock=vi.spyOn(Date,"now").mockReturnValue(Date.parse("2027-01-02T12:00:00Z"));
 try {
  const existing={...order(56,{priceTier:"big_wholesale"}),items:[{...order(56).items[0],id:1,giftBundleId:"z26-existing-test",giftRole:"paid",quantity:1,price:999,total:999},{...order(56).items[0],id:2,giftBundleId:"z26-existing-test",giftRole:"gift",quantity:1,price:0,total:0},{...order(56).items[0],id:3,giftBundleId:"z26-existing-test",giftRole:"gift",quantity:1,price:0,total:0}]};
  db.order.findUnique.mockResolvedValue(existing);
  await repriceOrder(9);
  expect(db.orderItem.update).toHaveBeenCalledWith({where:{id:1},data:{price:999,total:999}});
  expect(db.orderItem.update).toHaveBeenCalledWith({where:{id:2},data:{price:0,total:0}});
 } finally {clock.mockRestore();}
});
