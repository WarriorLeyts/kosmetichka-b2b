import { beforeEach, expect, it, vi } from "vitest";
import type { Customer } from "@prisma/client";
const m = vi.hoisted(() => ({
  notify: vi.fn(), run: vi.fn(), calc: vi.fn(), campaign: vi.fn(), transaction: vi.fn(),
  tx: {
    order: { findMany: vi.fn(), update: vi.fn() }, product: { findMany: vi.fn() },
    customer: { updateMany: vi.fn(), findUnique: vi.fn() }, orderItem: { update: vi.fn() },
    orderMessage: { create: vi.fn() }, maxmaTask: { create: vi.fn() },
  },
}));
vi.mock("./prisma", () => ({ prisma: { ...m.tx, $transaction: m.transaction } }));
vi.mock("./notify", () => ({ notifyManagerMessage: m.notify, notify: vi.fn() }));
vi.mock("./sms", () => ({ smsCustomer: vi.fn(), SMS_TEXT:{roleApproved:()=>"ok"} }));
vi.mock("./maxmaQueue", () => ({ runOrderMaxmaTasks: m.run }));
vi.mock("./maxma", () => ({ maxmaConfigured: () => true, calcLoyalty: m.calc, setOrderQuery: (lines:unknown,q:object)=>({lines,...q}) }));
vi.mock("./campaignSettings", () => ({ getCampaign: m.campaign }));
import { transferToWholesale } from "./wholesaleTransfer";
import { decideRoleRequest } from "./roleRequest";

const tx = m.tx;
const current = { id: 8, priceType: "retail", updatedAt: new Date(1), managerAcquisitionEligible: true } as Customer;
const convert = (tier: "wholesale"|"big_wholesale" = "wholesale") => transferToWholesale(current, {manager:"Опт А"},tier);
const item = { id: 5, productId: 7, productName: "Крем", price: 1800, quantity: 5 };
const order = { id: 1, total: 8900, items: [item], bonusesApplied: 100, bonusSpendLimit: 200 };
const prices = Object.entries({ retail:1800, discount:1400, wholesale:1000, big_wholesale:800 }).map(([priceType,price])=>({priceType,price}));
beforeEach(() => {
  vi.resetAllMocks();
  m.transaction.mockImplementation(fn => fn(tx));
  m.campaign.mockResolvedValue({enabled:false});
  tx.customer.updateMany.mockResolvedValue({ count: 1 });
  tx.order.findMany.mockResolvedValue([order]);
  tx.product.findMany.mockResolvedValue([{ id:7, name:"Крем", guid:"g", prices }]);
});
it("moves to the assigned manager, releases the retail reservation and notifies once",async()=>{
  await convert();
  expect(tx.customer.updateMany.mock.calls[0][0].data).toMatchObject({manager:"Опт А",priceType:"wholesale",managerAcquiredAt:expect.any(Date)});
  const where=tx.order.findMany.mock.calls[0][0].where;
  expect(where).toMatchObject({customerId:8,oneCExportedAt:null,oneCRef:null,oneCStockRef:null,OR:[{priceType:{in:["retail","discount"]}},{priceType:null}]});
  expect(where.status.in).not.toContain("cancelled");
  expect(where.status.in).not.toContain("exported");
  expect(tx.order.update.mock.calls[0][0].data).toMatchObject({priceTier:"wholesale",total:5000,bonusesApplied:0,bonusSpendLimit:null,bonusesCollected:0});
  expect(tx.orderItem.update.mock.calls[0][0].data.bonusDiscount).toBe(0);
  expect(tx.maxmaTask.create).toHaveBeenCalledWith({data:{orderId:1,action:"cancel"}});
  expect(m.run).toHaveBeenCalledWith(1);
  expect(m.notify.mock.calls[0][1].replace(/\s/g," ")).toContain("Было 8 900 ₽, стало 5 000 ₽");
  expect(tx.orderMessage.create).toHaveBeenCalledTimes(1);
  tx.customer.updateMany.mockResolvedValue({count:0});
  await expect(convert()).rejects.toThrow();
  expect(tx.maxmaTask.create).toHaveBeenCalledTimes(1);
  expect(m.notify).toHaveBeenCalledTimes(1);
});
it("selects a separate tier per order without a refund when there was no card spend",async()=>{
  tx.order.findMany.mockResolvedValue([1,5,63].map(quantity=>({id:quantity,total:1800*quantity,items:[{...item,id:quantity,quantity}]})));
  await convert();
  expect(tx.order.update.mock.calls.map(([q])=>[q.data.priceTier,q.data.total])).toEqual([["discount",1400],["wholesale",5000],["big_wholesale",50400]]);
  expect(tx.orderMessage.create).toHaveBeenCalledTimes(3);
  expect(tx.maxmaTask.create).not.toHaveBeenCalled();
});
it("approving a large wholesale request uses the assigned tier even for a small order",async()=>{
  tx.customer.findUnique.mockResolvedValue({...current,priceType:"discount",roleRequest:"big_wholesale",roleRequestStatus:"pending"});
  await decideRoleRequest(8,"approve");
  expect(tx.order.update.mock.calls[0][0].data.total).toBe(4000);
  expect(tx.customer.updateMany.mock.calls[0][0].data.roleRequest).toBeNull();
});
it("keeps a valid promo after a campaign discount but requests zero spend",async()=>{
  m.campaign.mockResolvedValue({enabled:true,wholesaleMin:5000,bigWholesaleMin:50000,discountSteps:[{from:5000,percent:10}]});
  tx.order.findMany.mockResolvedValue([{...order,promoCode:"SALE"}]);
  m.calc.mockResolvedValue({promo:{applied:true,discount:50,lines:[50]}});
  await convert();
  expect(m.calc.mock.calls[0][0]).toMatchObject({applyBonuses:0,spendAllowed:false,lines:[{total:4500}]});
  expect(tx.order.update.mock.calls[0][0].data).toMatchObject({total:4450,discount:550,promoCode:"SALE"});
  expect(tx.maxmaTask.create.mock.calls[0][0].data).toMatchObject({action:"set",payload:{applyBonuses:0}});
});
it("does not process a claimed export",async()=>{
  tx.order.findMany.mockResolvedValue([{...order,oneCSendingAt:new Date()}]);
  await expect(convert()).rejects.toThrow(/1С/);
  expect(tx.maxmaTask.create).not.toHaveBeenCalled();
  expect(m.notify).not.toHaveBeenCalled();
});
