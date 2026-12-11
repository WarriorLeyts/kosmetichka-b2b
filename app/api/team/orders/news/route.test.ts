import { beforeEach, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ allowed: true }));
const db = vi.hoisted(() => ({ orderMessage: { findMany: vi.fn() } }));
const marks = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("../../_auth", () => ({ ADMIN_MANAGER: ["admin", "manager"], requireStaff: async () => auth.allowed ? { ok: true, session: { id: 4, role: "manager" } } : { ok: false, response: new Response(null, { status: 401 }) } }));
vi.mock("@/lib/staffScope", () => ({ staffScope: async () => ({}), orderScopeWhere: () => ({ customer: { manager: "allowed" } }) }));
vi.mock("@/lib/customerChatMarks", () => ({ customerChatMarks: marks }));
import { GET } from "./route";
import { CUSTOMER_CONFIRMATION_TEXT } from "@/lib/customerChatNotice";
beforeEach(() => { vi.clearAllMocks(); auth.allowed = true; db.orderMessage.findMany.mockResolvedValue([{ orderId: 7 }]); marks.mockResolvedValue(new Map([[7, { lastCustomerMessageId: 11, lastStaffMessageId: 9 }]])); });
it("limits badge candidates to genuine messages in the manager scope and requests no chat bodies", async () => {
  expect((await GET()).status).toBe(200);
  expect(db.orderMessage.findMany.mock.calls[0][0].where).toMatchObject({ automatic: false, userId: null, isFromPicker: false, source: "customer", NOT: { text: CUSTOMER_CONFIRMATION_TEXT }, order: { customer: { manager: "allowed" } } });
  expect(marks).toHaveBeenCalledWith([7]);
});
it("denies guests before reading chat metadata", async () => {
  auth.allowed = false; expect((await GET()).status).toBe(401); expect(db.orderMessage.findMany).not.toHaveBeenCalled();
});
