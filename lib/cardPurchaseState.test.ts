import { beforeEach, describe, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ order: { findFirst: vi.fn() } }));
vi.mock("./prisma", () => ({ prisma: db }));
import { assertCanPurchaseCard, cardPurchaseState, CardAlreadyOrderedError } from "./cardPurchaseState";
const customer = { id: 8, priceType: "retail", loyaltyCard: null, maxmaDiscount: false };
beforeEach(() => { vi.clearAllMocks(); db.order.findFirst.mockResolvedValue(null); });
describe("one card for a customer", () => {
 it("blocks a second card while the first order is still pending, without treating it as an issued discount card", async () => {
  db.order.findFirst.mockResolvedValue({ id: 100 });
  expect(await cardPurchaseState(customer)).toEqual({ canPurchaseCard: false, cardPurchaseOrderId: 100 });
  await expect(assertCanPurchaseCard(customer)).rejects.toBeInstanceOf(CardAlreadyOrderedError);
  expect(customer.loyaltyCard).toBeNull();
 });
 it("excludes cancelled purchases and scopes the lookup to the same customer", async () => {
  expect(await cardPurchaseState(customer)).toEqual({ canPurchaseCard: true, cardPurchaseOrderId: null });
  expect(db.order.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ customerId: 8, status: { not: "cancelled" } }) }));
 });
 it("does not mistake the card in the currently assembled order for another order", async () => {
  await cardPurchaseState(customer, undefined, 77);
  expect(db.order.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: { not: 77 } }) }));
 });
 it("blocks an issued discount card independently of purchase history", async () => {
  expect((await cardPurchaseState({ ...customer, loyaltyCard: "90001", maxmaDiscount: true })).canPurchaseCard).toBe(false);
  expect(db.order.findFirst).not.toHaveBeenCalled();
 });
});
