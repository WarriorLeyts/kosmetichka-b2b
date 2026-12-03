import { beforeEach, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
const state = vi.hoisted(() => ({ role: "manager", visible: true, claim: 1 }));
const db = vi.hoisted(() => ({ order: { findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() }, product: { findMany: vi.fn() }, orderItem: { deleteMany: vi.fn(), create: vi.fn(), findMany: vi.fn() }, orderItemCheck: { deleteMany: vi.fn() }, orderItemPhoto: { deleteMany: vi.fn() }, orderItemChange: { createMany: vi.fn() }, orderMessage: { create: vi.fn() }, adminAuditLog: { create: vi.fn() }, $transaction: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/staffScope", () => ({ staffSeesOrder: async () => state.visible }));
vi.mock("../../../_auth", () => ({ ADMIN_MANAGER: ["admin", "manager"], requireStaff: async () => ["admin", "manager"].includes(state.role) ? { ok: true, session: { id: 5, role: state.role, login: "staff" } } : { ok: false, response: NextResponse.json({}, { status: 403 }) } }));
vi.mock("@/lib/orderChanges", () => ({ diffLines: () => [{ kind: "added", productId: 4, productName: "Four", quantity: 1, price: 0 }], changeChatMessage: async () => "new scents" }));
vi.mock("@/lib/maxmaOrders", () => ({ isMaxmaOrder: () => false, recalcOrderLoyalty: vi.fn() }));
vi.mock("@/lib/notify", () => ({ notifyLater: vi.fn() }));
import { PERFUME_BUNDLE_PRODUCTS } from "@/lib/perfumeBundle";
import { GET, PUT } from "./route";
const rows = () => [1, 2, 3].map((id, slot) => ({ id: id + 10, orderId: 42, productId: id, productName: `Scent ${id}`, quantity: 2, price: slot === 0 ? 999 : 0, total: slot === 0 ? 1998 : 0, giftBundleId: "pack", giftRole: slot === 0 ? "paid" : "gift", discount: 0, bonusDiscount: 0 }));
let order: any;
let products: any[];
const ctx = { params: Promise.resolve({ id: "42" }) };
const call = (body: unknown = { group: "pack", productIds: [4, 4, 1] }) => PUT(new Request("https://test.invalid", { method: "PUT", body: JSON.stringify(body) }), ctx);
beforeEach(() => {
  vi.clearAllMocks(); state.role = "manager"; state.visible = true; state.claim = 1;
  order = { id: 42, status: "assembly", updatedAt: new Date(), customerId: 7, priceType: "wholesale", customer: { priceType: "wholesale" }, items: rows() };
  products = PERFUME_BUNDLE_PRODUCTS.map((p, i) => ({ ...p, id: i + 1, name: `Scent ${i + 1}`, barcode: `123${i}`, stock: 100, wholesaleStock: 20, images: [], assortmentEnabled: false }));
  db.order.findUnique.mockImplementation(async () => order); db.product.findMany.mockImplementation(async () => products);
  db.$transaction.mockImplementation(async fn => fn(db)); db.order.updateMany.mockImplementation(async () => ({ count: state.claim }));
  db.orderItem.findMany.mockResolvedValue(rows());
});
it("restricts both reads and writes to authorized managers/admins and their orders", async () => {
  state.role = "picker"; expect((await call()).status).toBe(403); expect((await GET(new Request("https://test.invalid?group=pack"), ctx)).status).toBe(403);
  state.role = "manager"; state.visible = false; expect((await call()).status).toBe(404); expect(db.order.findUnique).not.toHaveBeenCalled();
});
it("does not edit completed, sending or exported orders", async () => {
  for (const patch of [{ status: "payment" }, { oneCExportedAt: new Date() }, { oneCSendingAt: new Date() }, { oneCRef: "ref" }]) { const old = { ...order }; Object.assign(order, patch); expect((await call()).status).toBe(409); order = old; }
  expect(db.$transaction).not.toHaveBeenCalled();
});
it("rejects arbitrary products, injected fields and incomplete selections", async () => {
  expect((await call({ group: "pack", productIds: [1, 2, 99] })).status).toBe(400);
  expect((await call({ group: "pack", productIds: [1, 2] })).status).toBe(400);
  expect((await call({ group: "pack", productIds: [1, 2, 3], price: 1 })).status).toBe(400);
  expect(db.$transaction).not.toHaveBeenCalled();
});
it("checks combined repeated scents across all packs and other order lines", async () => {
  products[3].wholesaleStock = 3; expect((await call()).status).toBe(400);
  products[3].wholesaleStock = 4; order.items.push({ ...rows()[0], id: 99, productId: 4, quantity: 1, giftBundleId: null }); expect((await call()).status).toBe(400);
  expect(db.$transaction).not.toHaveBeenCalled();
});
it("returns stock excluding the other order lines and preserves current selections", async () => {
  order.items.push({ ...rows()[0], productId: 4, quantity: 3, giftBundleId: null });
  const res = await GET(new Request("https://test.invalid?group=pack"), ctx); expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ packs: 2, productIds: [1, 2, 3], products: expect.arrayContaining([expect.objectContaining({ id: 4, available: 17 })]) });
});
it("does not change a group when the composition is unchanged", async () => {
  expect(await (await call({ group: "pack", productIds: [3, 1, 2] })).json()).toHaveProperty("changed", false); expect(db.$transaction).not.toHaveBeenCalled();
});
it("atomically replaces all three rows, retains pack quantity and price, resets picking, and logs the change", async () => {
  expect((await call()).status).toBe(200);
  expect(db.orderItem.create.mock.calls.map(([arg]) => [arg.data.productId, arg.data.quantity, arg.data.price, arg.data.total])).toEqual([[4, 2, 999, 1998], [4, 2, 0, 0], [1, 2, 0, 0]]);
  expect(db.orderItemCheck.deleteMany).toHaveBeenCalledWith({ where: { orderItemId: { in: [11, 12, 13] } } }); expect(db.orderItemPhoto.deleteMany).toHaveBeenCalled();
  expect(db.order.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { customerConfirmed: false } }));
  expect(db.order.update).toHaveBeenCalledWith({ where: { id: 42 }, data: { total: 1998 } });
  expect(db.orderMessage.create).toHaveBeenCalled(); expect(db.adminAuditLog.create).toHaveBeenCalled();
});
it("stops before mutation if another operation changed the order", async () => {
  state.claim = 0; expect((await call()).status).toBe(409); expect(db.orderItem.deleteMany).not.toHaveBeenCalled();
});
it("rejects a broken bundle instead of partially replacing it", async () => {
  order.items[1].quantity = 1; expect((await call()).status).toBe(409); expect(db.$transaction).not.toHaveBeenCalled();
});
