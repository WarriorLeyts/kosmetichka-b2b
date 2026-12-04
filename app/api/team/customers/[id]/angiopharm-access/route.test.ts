import { beforeEach, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
const state = vi.hoisted(() => ({ role: "manager", visible: true, enabled: false, exists: true }));
const db = vi.hoisted(() => ({ customer: { findUnique: vi.fn(), update: vi.fn() }, adminAuditLog: { create: vi.fn() }, $queryRaw: vi.fn(), $transaction: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/staffScope", () => ({ staffSeesCustomer: async () => state.visible }));
vi.mock("../../../_auth", () => ({ ADMIN_MANAGER: ["admin", "manager"], requireStaff: async () => ["admin", "manager"].includes(state.role) ? { ok: true, session: { id: 5, role: state.role, login: "staff" } } : { ok: false, response: NextResponse.json({}, { status: 403 }) } }));
vi.mock("@/lib/proofs", () => ({ SHOP_TYPE_LABELS: {}, proofViewUrl: vi.fn() }));
import { GET as getCustomer } from "../route";
import { PUT } from "./route";
const call = (body: unknown = { enabled: true }, id = "7") => PUT(new Request("https://test.invalid", { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
beforeEach(() => {
  vi.clearAllMocks(); state.role = "manager"; state.visible = true; state.enabled = false; state.exists = true;
  db.customer.findUnique.mockImplementation(async () => state.exists ? { angiopharmAccess: state.enabled } : null);
  db.customer.update.mockImplementation(async ({ data }) => { state.enabled = data.angiopharmAccess; return data; });
  db.$transaction.mockImplementation(async fn => fn(db));
});
it("limits changes to staff allowed to view the customer", async () => {
  state.role = "picker"; expect((await call()).status).toBe(403); state.role = "manager"; state.visible = false; expect((await call()).status).toBe(404); expect(db.$transaction).not.toHaveBeenCalled();
});
it("rejects malformed IDs, non-boolean values and injected customer IDs", async () => {
  expect((await call({ enabled: true }, "invalid")).status).toBe(400); expect((await call({ enabled: "true" })).status).toBe(400); expect((await call({ enabled: true, customerId: 99 })).status).toBe(400); expect(db.$transaction).not.toHaveBeenCalled();
});
it("opens personal access for a customer without requiring an order", async () => {
  expect(await (await call()).json()).toMatchObject({ enabled: true, changed: true, customerId: 7 });
  expect(db.$queryRaw).toHaveBeenCalled(); expect(db.customer.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { angiopharmAccess: true } });
  expect(db.adminAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ entityId: "7", userId: 5, before: { enabled: false }, after: { enabled: true, source: "customer-card" } }) });
});
it("does not repeat updates or audit on retry", async () => {
  state.enabled = true; expect(await (await call()).json()).toHaveProperty("changed", false); expect(db.customer.update).not.toHaveBeenCalled(); expect(db.adminAuditLog.create).not.toHaveBeenCalled();
});
it("lets an administrator close the same personal access", async () => {
  state.role = "admin"; state.enabled = true; expect((await call({ enabled: false })).status).toBe(200); expect(db.customer.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { angiopharmAccess: false } }); expect(state.enabled).toBe(false);
});
it("returns 404 if the customer was deleted", async () => {
  state.exists = false; expect((await call()).status).toBe(404); expect(db.customer.update).not.toHaveBeenCalled(); expect(db.adminAuditLog.create).not.toHaveBeenCalled();
});

it("returns the same saved permission in the customer card", async () => {
  state.enabled = true;
  db.customer.findUnique.mockResolvedValueOnce({ id: 7, name: "Client", priceType: "wholesale", angiopharmAccess: true, proofs: [], _count: { orders: 0 }, createdAt: new Date(), updatedAt: new Date() });
  const response = await getCustomer(new Request("https://test.invalid"), { params: Promise.resolve({ id: "7" }) });
  expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ customer: { id: 7, angiopharmAccess: true, ordersCount: 0 } });
  expect(db.customer.findUnique).toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({ angiopharmAccess: true }) }));
});
