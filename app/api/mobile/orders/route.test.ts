import { describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  order: { count: vi.fn(), findMany: vi.fn(async () => []), aggregate: vi.fn() },
  orderItem: { groupBy: vi.fn(async () => []) },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("../_auth", () => ({ currentCustomerId: async () => 17 }));
vi.mock("@/lib/realtime", () => ({ onLive: vi.fn() }));
import { GET } from "./route";

describe("purchase history summary", () => {
  it("shows zero spending when no orders have reached 1C", async () => {
    db.order.count.mockResolvedValue(17);
    db.order.aggregate.mockResolvedValue({ _sum: { total: null }, _count: { id: 0 } });
    const data = await (await GET(new Request("https://site/api/mobile/orders"))).json();
    expect(db.order.aggregate).toHaveBeenCalledWith({ where: { customerId: 17, status: "exported" }, _sum: { total: true }, _count: { id: true } });
    expect(data.stats).toMatchObject({ totalOrders: 0, totalSum: 0 });
    expect(data.totalCount).toBe(17);
  });
  it("keeps all-time completed spend and completed count when showing cancelled orders", async () => {
    db.order.count.mockResolvedValueOnce(4);
    db.order.aggregate.mockResolvedValue({ _sum: { total: 2500 }, _count: { id: 2 } });
    const data = await (await GET(new Request("https://site/api/mobile/orders?status=cancelled"))).json();
    expect(db.order.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { customerId: 17, status: "cancelled" } }));
    expect(db.order.aggregate).toHaveBeenLastCalledWith({ where: { customerId: 17, status: "exported" }, _sum: { total: true }, _count: { id: true } });
    expect(data.stats).toMatchObject({ totalOrders: 2, totalSum: 2500 });
    expect(data.totalCount).toBe(4);
  });
});
