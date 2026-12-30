import { expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({
  order: { findUnique: vi.fn(), update: vi.fn() },
  orderMessage: { count: vi.fn(async () => 3) },
  notification: { updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "t" }) }) }));
vi.mock("@/lib/customerAuth", () => ({ verifyCustomerToken: async () => ({ id: 7 }) }));
import { GET } from "./route";
const fetchCount = () => GET(new Request("https://example.org/messages?unread=1"), { params: Promise.resolve({ id: "42" }) });
it("counts only new staff messages without marking the thread read", async () => {
  const at = new Date();
  db.order.findUnique.mockResolvedValue({ customerId: 7, customerChatSeenAt: at });
  expect(await (await fetchCount()).json()).toEqual({ unread: 3 });
  expect(db.orderMessage.count).toHaveBeenCalledWith({ where: {
    orderId: 42, source: "customer", createdAt: { gt: at },
    OR: [{ userId: { not: null } }, { isFromPicker: true }],
  } });
  expect(db.order.update).not.toHaveBeenCalled();
  expect(db.notification.updateMany).not.toHaveBeenCalled();
});
it("denies access to another customer's count", async () => {
  db.order.findUnique.mockResolvedValue({ customerId: 8 });
  expect((await fetchCount()).status).toBe(404);
});
