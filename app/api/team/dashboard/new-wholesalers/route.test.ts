import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ role: "admin", start: true, rows: [] as unknown[], customer: vi.fn(), grouped: vi.fn(), orders: vi.fn(), setting: vi.fn() }));
vi.mock("../../_auth", () => ({ ADMIN_ONLY: ["admin"], requireStaff: vi.fn(async (roles: string[]) => roles.includes(m.role) ? { ok: true, session: { role: m.role } } : { ok: false, response: Response.json({ error: "Forbidden" }, { status: m.role === "none" ? 401 : 403 }) }) }));
vi.mock("@/lib/prisma", () => ({ prisma: { customer: { findMany: m.customer }, order: { groupBy: m.grouped, findMany: m.orders }, cmsSetting: { findUnique: m.setting } } }));
import { GET } from "./route";
import { wholesaleCohort } from "@/lib/dashboardMetrics";
const at = new Date("2026-12-08T10:00:00Z"), start = new Date("2026-12-01T21:00:00Z");
const client = (id: number, assigned: string, ordered: string) => ({ id, name: `Client ${id}`, companyName: null, phone: null, manager: "Manager", managerAcquiredAt: new Date(assigned), orders: [{ createdAt: new Date(ordered) }] });
const req = (q = "period=7d") => new Request(`https://x/api/team/dashboard/new-wholesalers?${q}`);
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(at); m.role = "admin"; m.start = true;
  m.rows = [client(1,"2026-12-02T10:00:00Z","2026-11-25T10:00:00Z"), client(2,"2026-11-25T10:00:00Z","2026-12-03T10:00:00Z"), client(3,"2026-11-25T10:00:00Z","2026-11-25T10:00:00Z")];
  m.customer.mockImplementation(async () => m.rows);
  m.setting.mockImplementation(async () => m.start ? { value: { startedAt: "2026-12-01T20:18:00Z" } } : null);
  m.grouped.mockResolvedValue([{ customerId: 1, _count: { id: 2 }, _sum: { total: 999 } }, { customerId: 2, _count: { id: 1 }, _sum: { total: 500 } }]);
  m.orders.mockResolvedValue([{ id: 42, status: "exported", total: 999, createdAt: at, _count: { items: 3 } }]);
});
afterEach(() => vi.useRealTimers());
describe("admin wholesale acquisition drilldown", () => {
  it.each(["manager", "picker", "none"])("blocks %s before reading private data", async role => {
    m.role = role; expect((await GET(req())).status).toBe(role === "none" ? 401 : 403);
    expect(m.customer).not.toHaveBeenCalled(); expect(m.setting).not.toHaveBeenCalled();
  });
  it("returns the same cohort as the counter, excludes old acquisitions and keeps original qualification order", async () => {
    const response = await GET(req()); const d = await response.json();
    expect(d.totalCustomers).toBe(wholesaleCohort(m.rows as Parameters<typeof wholesaleCohort>[0],start,at));
    expect(d.customers.map((c: { id: number }) => c.id)).toEqual([2,1]);
    expect(d).toMatchObject({ totalCustomers: 2, totalOrders: 3, totalAmount: 1499, page: 1, hasMore: false });
    expect(d.customers[1]).toMatchObject({ ordersCount: 2, ordersTotal: 999, manager: "Manager" });
    expect(d.customers[0].orders).toBeUndefined();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const qualifying = { status: "exported", priceType: { in: ["wholesale", "big_wholesale"] } };
    const customers = m.customer.mock.calls[0][0];
    expect(customers.where.orders.some).toEqual(qualifying);
    expect(customers.select.orders.where).toEqual(qualifying);
    const query = m.grouped.mock.calls[0][0];
    expect(query.where).toMatchObject({ status: "exported", priceType: { in: ["wholesale","big_wholesale"] }, customerId: { in: [2,1] }, createdAt: { gte: start, lte: at } });
  });
  it("pins the selected Moscow period to the summary snapshot", async () => {
    await GET(req("period=today&asOf=2026-12-07T20%3A59%3A00Z"));
    expect(m.customer.mock.calls[0][0].where.managerAcquiredAt.lte.toISOString()).toBe("2026-12-07T20:59:00.000Z");
  });
  it("does not invent historical acquisition before tracking starts", async () => {
    m.start = false; const d = await (await GET(req())).json();
    expect(d).toMatchObject({ totalCustomers: null, customers: [], totalOrders: 0 });
    expect(m.customer).not.toHaveBeenCalled(); expect(m.grouped).not.toHaveBeenCalled();
  });
  it.each(["page=0", "page=-1", "page=abc", "customerId=0", "customerId=1.2", "asOf=bad", "asOf=2030-01-01"])("rejects invalid %s", async query => {
    expect((await GET(req(query))).status).toBe(400); expect(m.customer).not.toHaveBeenCalled();
  });
  it("does not expose orders for an arbitrary or out-of-period customer", async () => {
    expect((await GET(req("period=7d&customerId=3"))).status).toBe(404);
    expect(m.orders).not.toHaveBeenCalled();
  });
  it("loads only qualifying customer's selected-period wholesale orders with stable pagination", async () => {
    const d = await (await GET(req("period=7d&customerId=1&page=2"))).json();
    expect(d.orders[0]).toMatchObject({ id: 42, statusLabel: "В 1С", total: 999 });
    expect(m.orders.mock.calls[0][0]).toMatchObject({ where: { customerId: 1, status: "exported", priceType: { in: ["wholesale","big_wholesale"] }, createdAt: { gte: start, lte: at } }, skip: 20, take: 21, orderBy: [{ createdAt: "desc" },{ id: "desc" }] });
  });
  it("keeps zero-order cohort members when assignment happened after an older order", async () => {
    m.grouped.mockResolvedValue([]); const d = await (await GET(req())).json();
    expect(d.totalCustomers).toBe(2); expect(d.customers[0]).toMatchObject({ ordersCount: 0, ordersTotal: 0 });
  });
  it("paginates customers without changing full cohort totals", async () => {
    m.rows = Array.from({length:26},(_,i)=>client(i+1,"2026-12-02T10:00:00Z","2026-12-02T10:00:00Z"));
    const first = await (await GET(req())).json(), next = await (await GET(req("period=7d&page=2"))).json();
    expect(first.customers).toHaveLength(25); expect(first.hasMore).toBe(true);
    expect(next.customers.map((c: { id:number })=>c.id)).toEqual([1]); expect(next.totalCustomers).toBe(26); expect(next.hasMore).toBe(false);
  });
});
