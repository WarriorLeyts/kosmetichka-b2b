import { beforeEach, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ orderMessage: { groupBy: vi.fn() }, $queryRaw: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
import { customerChatMarks, CUSTOMER_ACTIVITY_LIMIT } from "./customerChatMarks";
import { CUSTOMER_CONFIRMATION_TEXT } from "./customerChatNotice";
beforeEach(() => { vi.clearAllMocks(); db.orderMessage.groupBy.mockResolvedValue([]); db.$queryRaw.mockResolvedValue([]); });

it("does no work for an empty authorized order list", async () => {
  expect((await customerChatMarks([], { preview: true })).size).toBe(0); expect(db.orderMessage.groupBy).not.toHaveBeenCalled(); expect(db.$queryRaw).not.toHaveBeenCalled();
});
it("excludes automation, staff-authored lines and legacy confirmations from customer marks", async () => {
  db.orderMessage.groupBy.mockResolvedValueOnce([{ orderId: 42, _max: { id: 5, createdAt: new Date("2026-12-11T10:00:00Z") } }]).mockResolvedValueOnce([{ orderId: 42, _max: { id: 3 } }]);
  const result = await customerChatMarks([42, 43]);
  expect(result.get(42)).toEqual({ lastCustomerMessageId: 5, lastCustomerMessageAt: "2026-12-11T10:00:00.000Z", lastStaffMessageId: 3 });
  expect(result.get(43)?.lastCustomerMessageId).toBeNull();
  expect(db.orderMessage.groupBy.mock.calls[0][0].where).toMatchObject({ orderId: { in: [42, 43] }, source: "customer", userId: null, isFromPicker: false, automatic: false, NOT: { text: CUSTOMER_CONFIRMATION_TEXT } });
  expect(db.orderMessage.groupBy.mock.calls[1][0].where).toMatchObject({ isFromPicker: true, automatic: false });
  expect(db.$queryRaw).not.toHaveBeenCalled();
});
it("adds previews using one bounded batch rather than per-order chat requests", async () => {
  db.$queryRaw.mockResolvedValue([{ id: 7, orderId: 42, text: "Отправите сегодня?", createdAt: new Date("2026-12-11T10:00:00Z") }, { id: 8, orderId: 43, text: JSON.stringify({ _t: "product-request", name: "Тушь", quantity: 2 }), createdAt: new Date("2026-12-11T10:01:00Z") }]);
  const result = await customerChatMarks([42, 43], { preview: true });
  expect(result.get(42)?.customerActivity?.[0]).toMatchObject({ id: 7, kind: "text", text: "Отправите сегодня?" });
  expect(result.get(43)?.customerActivity?.[0]).toMatchObject({ kind: "product-request", product: { name: "Тушь", quantity: 2 } });
  expect(result.get(42)?.customerActivityLimit).toBe(CUSTOMER_ACTIVITY_LIMIT); expect(db.$queryRaw).toHaveBeenCalledTimes(1);
  expect(result.get(42)?.lastCustomerMessageId).toBe(7); expect(result.get(43)?.lastCustomerMessageId).toBe(8);
});
