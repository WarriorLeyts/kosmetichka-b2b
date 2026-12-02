import { categoryCPresentation } from "@/lib/categoryCSettings";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ORDER_STATUS_LABELS } from "@/lib/orderStatus";
import { ADMIN_MANAGER, requireStaff } from "../_auth";
import { customerScopeWhere, orderScopeWhere, staffScope } from "@/lib/staffScope";
import { ACQUISITION_START_KEY, ACTIVE_DASHBOARD_STATUSES, CARD_ITEM_WHERE, WHOLESALE_ORDER_TYPES, cardCustomers, dashboardRange, wholesaleCohort } from "@/lib/dashboardMetrics";

export const dynamic = "force-dynamic";
/** The selected Moscow period applies to the whole summary. No period keeps legacy app scope. */
export async function GET(request: Request) {
  const auth = await requireStaff(ADMIN_MANAGER);
  if (!auth.ok) return auth.response;
  const params = new URL(request.url).searchParams;
  const now = new Date();
  const range = dashboardRange(params.get("period"), now);
  const today = dashboardRange("today", now);
  const week = dashboardRange("7d", now);
  const sc = await staffScope(auth.session);
  const mine = orderScopeWhere(sc);
  const selected = { ...mine, createdAt: range.createdAt };
  const groupArgs = { by: ["status"] as ["status"], _count: { id: true as const }, _sum: { total: true as const } };
  const [groups, customerGroups, recentOrders, pendingOrdersCount] = await Promise.all([
    prisma.order.groupBy({ ...groupArgs, where: selected }),
    prisma.order.groupBy({ by: ["customerId"], where: { ...selected, status: { not: "cancelled" } } }),
    prisma.order.findMany({ where: selected, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 10,
      select: { id: true, status: true, total: true, createdAt: true,
        customer: { select: { name: true, companyName: true, phone: true, manager: true, priceType: true, oneCId: true } },
        _count: { select: { items: true } } } }),
    prisma.order.count({ where: { ...mine, status: "pending" } }),
  ]);
  const completed = groups.find(g => g.status === "exported");
  const revenue = completed?._sum.total ?? 0;
  const completedCount = completed?._count.id ?? 0;
  // Compatibility data for older installed Team apps. New UI reads summary and pendingOrdersCount.
  const [todayGroups, activeGroups, weekRevenue, totalCustomers, newCustomersToday] = await Promise.all([
    range.period === "today" ? Promise.resolve(groups) : prisma.order.groupBy({ ...groupArgs, where: { ...mine, createdAt: today.createdAt } }),
    params.has("period") ? Promise.resolve(groups) : prisma.order.groupBy({ ...groupArgs, where: mine }),
    prisma.order.aggregate({ where: { ...mine, status: "exported", createdAt: week.createdAt }, _sum: { total: true } }),
    prisma.customer.count({ where: { ...customerScopeWhere(sc), isApproved: true } }),
    prisma.customer.count({ where: { ...customerScopeWhere(sc), createdAt: today.createdAt } }),
  ]);
  const activeByStatus = ACTIVE_DASHBOARD_STATUSES.map(status => ({ status,
    label: status === "payment" ? "Ожидают 1С" : ORDER_STATUS_LABELS[status] ?? status,
    count: activeGroups.find(g => g.status === status)?._count.id ?? 0 }));
  const activeTotal = activeByStatus.reduce((n, r) => n + r.count, 0);
  let acquisition;
  if (auth.session.role === "admin") {
    const [cards, acquired, start] = await Promise.all([
      prisma.orderItem.findMany({ where: { ...CARD_ITEM_WHERE, order: { status: "exported", createdAt: range.createdAt } },
        select: { price: true, total: true, quantity: true, order: { select: { customerId: true } } } }),
      prisma.customer.findMany({ where: { managerAcquiredAt: { not: null, lte: range.to },
        orders: { some: { status: { not: "cancelled" }, priceType: { in: WHOLESALE_ORDER_TYPES } } } },
        select: { managerAcquiredAt: true, orders: { where: { status: { not: "cancelled" }, priceType: { in: WHOLESALE_ORDER_TYPES } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1, select: { createdAt: true } } } }),
      prisma.cmsSetting.findUnique({ where: { key: ACQUISITION_START_KEY }, select: { value: true } }),
    ]);
    const stored = start?.value as { startedAt?: string } | null;
    const trackingSince = stored?.startedAt && Number.isFinite(Date.parse(stored.startedAt)) ? stored.startedAt : null;
    const historyPartial = !trackingSince || !range.from || range.from.getTime() < Date.parse(trackingSince);
    acquisition = { ...cardCustomers(cards), newWholesale: trackingSince ? wholesaleCohort(acquired, range.from, range.to) : null,
      wholesaleTrackingSince: trackingSince, wholesaleHistoryPartial: historyPartial };
  }
  return NextResponse.json({
    categoryC: await categoryCPresentation(),
    period: range.period, periodFrom: range.from?.toISOString() ?? null, periodTo: range.to.toISOString(),
    summary: { ordersCount: groups.reduce((n, g) => n + g._count.id, 0), revenue,
      averageOrder: completedCount ? Math.round(revenue / completedCount) : 0,
      customers: customerGroups.length, completed: completedCount },
    today: { ordersCount: todayGroups.reduce((n, g) => n + g._count.id, 0),
      revenue: todayGroups.find(g => g.status === "exported")?._sum.total ?? 0,
      byStatus: Object.fromEntries(todayGroups.map(g => [g.status, g._count.id])) },
    active: { total: activeTotal, byStatus: activeByStatus },
    statusCounts: groups.map(g => ({ status: g.status,
      label: g.status === "exported" ? "В 1С" : g.status === "payment" ? "Ожидают 1С" : ORDER_STATUS_LABELS[g.status] ?? g.status,
      count: g._count.id })),
    pendingOrdersCount,
    weekRevenue: weekRevenue._sum.total ?? 0,
    customers: { totalApproved: totalCustomers, newToday: newCustomersToday },
    ...(acquisition ? { acquisition } : {}),
    recentOrders: recentOrders.map(o => ({ id: o.id, status: o.status,
      statusLabel: o.status === "exported" ? "В 1С" : ORDER_STATUS_LABELS[o.status] ?? o.status,
      total: o.total, createdAt: o.createdAt.toISOString(), itemsCount: o._count.items, customer: o.customer,
      clientName: o.customer.companyName || o.customer.name || o.customer.phone || "—" })),
    statusLabels: ORDER_STATUS_LABELS,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
