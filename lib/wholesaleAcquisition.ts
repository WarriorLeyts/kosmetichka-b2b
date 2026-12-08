import { prisma } from "./prisma";
import { WHOLESALE_ORDER_TYPES, wholesaleCohortRows } from "./dashboardMetrics";

export const wholesaleOrderWhere = { status: { not: "cancelled" }, priceType: { in: WHOLESALE_ORDER_TYPES } };

/** Counter and drilldown share the first order + first manager qualification rule. */
export async function loadWholesaleCohort(range: { from: Date | null; to: Date }) {
  const rows = await prisma.customer.findMany({
    where: { managerAcquiredAt: { not: null, lte: range.to }, orders: { some: wholesaleOrderWhere } },
    select: { id: true, name: true, companyName: true, phone: true, manager: true, managerAcquiredAt: true,
      orders: { where: wholesaleOrderWhere, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1, select: { createdAt: true } } },
  });
  return wholesaleCohortRows(rows, range.from, range.to).map(c => ({ ...c,
    qualifiedAt: new Date(Math.max(c.managerAcquiredAt!.getTime(), c.orders[0].createdAt.getTime())),
  })).sort((a, b) => b.qualifiedAt.getTime() - a.qualifiedAt.getTime() || b.id - a.id);
}
