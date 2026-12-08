import { CARD_PRODUCT_NAME } from "./cardPurchase";
export type DashboardPeriod = "today" | "7d" | "30d" | "all";
const DAY = 86_400_000;
/** Calendar days in Moscow, including today; independent of the server's timezone. */
export function dashboardRange(raw: string | null, now = new Date()) {
  const period: DashboardPeriod = raw === "all" || raw === "7d" || raw === "30d" ? raw : "today";
  const day = new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
  const start = new Date(`${day}T00:00:00+03:00`);
  const from = period === "all" ? null : new Date(start.getTime() - (period === "7d" ? 6 : period === "30d" ? 29 : 0) * DAY);
  return { period, from, to: now, createdAt: { ...(from ? { gte: from } : {}), lte: now } };
}
export const ACTIVE_DASHBOARD_STATUSES = ["pending", "approved", "assembly", "consultation", "payment"];
export const WHOLESALE_ORDER_TYPES = ["wholesale", "big_wholesale"];
/** A first assignment is counted only after a genuinely unassigned customer is linked successfully. */
export function managerAcquisitionData(customer: { manager?: string | null; managerAcquiredAt?: Date | null; managerAcquisitionEligible?: boolean }, group: string | null, priceType: string, now = new Date()) {
  return WHOLESALE_ORDER_TYPES.includes(priceType) && !customer.manager?.trim() && group?.trim() && customer.managerAcquisitionEligible === true && !customer.managerAcquiredAt
    ? { managerAcquiredAt: now } : {};
}
export function cardCustomers(rows: { price: number; total: number; quantity: number; order: { customerId: number } }[]) {
  const paid = new Set<number>(), free = new Set<number>();
  for (const r of rows) {
    if (r.quantity <= 0) continue;
    if (r.price > 0 && r.total > 0) paid.add(r.order.customerId);
    else if (r.price === 0 && r.total === 0) free.add(r.order.customerId);
  }
  return { paidCards: paid.size, freeCards: free.size };
}
export function wholesaleCohortRows<T extends { managerAcquiredAt: Date | null; orders: { createdAt: Date }[] }>(rows: T[], from: Date | null, to: Date): T[] {
  return rows.filter(r => {
    if (!r.managerAcquiredAt || !r.orders[0]) return false;
    const qualifiedAt = Math.max(r.managerAcquiredAt.getTime(), r.orders[0].createdAt.getTime());
    return (!from || qualifiedAt >= from.getTime()) && qualifiedAt <= to.getTime();
  });
}
export function wholesaleCohort(rows: { managerAcquiredAt: Date | null; orders: { createdAt: Date }[] }[], from: Date | null, to: Date) {
  return wholesaleCohortRows(rows, from, to).length;
}
export const CARD_ITEM_WHERE = { productName: { equals: CARD_PRODUCT_NAME, mode: "insensitive" as const } };
export const ACQUISITION_START_KEY = "analytics.manager-acquisition-start";
