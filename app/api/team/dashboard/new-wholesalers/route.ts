import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ACQUISITION_START_KEY, dashboardRange } from "@/lib/dashboardMetrics";
import { loadWholesaleCohort, wholesaleOrderWhere } from "@/lib/wholesaleAcquisition";
import { ORDER_STATUS_LABELS } from "@/lib/orderStatus";
import { ADMIN_ONLY, requireStaff } from "../../_auth";

export const dynamic = "force-dynamic";
const PAGE_SIZE = 25, ORDER_PAGE_SIZE = 20;
const headers = { "Cache-Control": "private, no-store" };
const respond = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });
function positive(raw: string | null, fallback: number) {
  if (raw === null) return fallback;
  return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) && Number(raw) > 0 && Number(raw) <= 1_000_000 ? Number(raw) : null;
}

/** Admin-only, read-only details of the exact acquisition cohort in the summary. */
export async function GET(request: Request) {
  const auth = await requireStaff(ADMIN_ONLY);
  if (!auth.ok) return auth.response;
  const params = new URL(request.url).searchParams;
  const page = positive(params.get("page"), 1), customerId = positive(params.get("customerId"), 0);
  const now = new Date(), asOf = params.get("asOf");
  const at = asOf ? new Date(asOf) : now;
  if (!page || customerId === null || !Number.isFinite(at.getTime()) || at.getTime() > now.getTime() + 1000) {
    return respond({ error: "Некорректный период или страница" }, 400);
  }
  const range = dashboardRange(params.get("period"), at);
  const start = await prisma.cmsSetting.findUnique({ where: { key: ACQUISITION_START_KEY }, select: { value: true } });
  const stored = start?.value as { startedAt?: string } | null;
  const trackingSince = stored?.startedAt && Number.isFinite(Date.parse(stored.startedAt)) ? stored.startedAt : null;
  const cohort = trackingSince ? await loadWholesaleCohort(range) : [];
  const orderWhere = { ...wholesaleOrderWhere, createdAt: range.createdAt };
  if (customerId) {
    if (!cohort.some(c => c.id === customerId)) return respond({ error: "Клиент не входит в выбранный период" }, 404);
    const orders = await prisma.order.findMany({ where: { ...orderWhere, customerId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * ORDER_PAGE_SIZE, take: ORDER_PAGE_SIZE + 1,
      select: { id: true, status: true, total: true, createdAt: true, _count: { select: { items: true } } } });
    return respond({ customerId, page, hasMore: orders.length > ORDER_PAGE_SIZE,
      orders: orders.slice(0, ORDER_PAGE_SIZE).map(o => ({ id: o.id, total: o.total, status: o.status,
        statusLabel: o.status === "exported" ? "В 1С" : o.status === "payment" ? "Ожидают 1С" : ORDER_STATUS_LABELS[o.status] ?? o.status,
        createdAt: o.createdAt.toISOString(), itemsCount: o._count.items })) });
  }
  const grouped = cohort.length ? await prisma.order.groupBy({ by: ["customerId"],
    where: { ...orderWhere, customerId: { in: cohort.map(c => c.id) } }, _count: { id: true }, _sum: { total: true } }) : [];
  const totals = new Map(grouped.map(g => [g.customerId, { ordersCount: g._count.id, ordersTotal: g._sum.total ?? 0 }]));
  return respond({ period: range.period, periodFrom: range.from?.toISOString() ?? null, periodTo: at.toISOString(),
    trackingSince, historyPartial: !trackingSince || !range.from || range.from.getTime() < Date.parse(trackingSince),
    totalCustomers: trackingSince ? cohort.length : null,
    totalOrders: grouped.reduce((sum, g) => sum + g._count.id, 0), totalAmount: grouped.reduce((sum, g) => sum + (g._sum.total ?? 0), 0),
    page, hasMore: page * PAGE_SIZE < cohort.length,
    customers: cohort.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(c => ({ id: c.id, name: c.name, companyName: c.companyName,
      phone: c.phone, manager: c.manager, managerAcquiredAt: c.managerAcquiredAt, qualifiedAt: c.qualifiedAt,
      ...(totals.get(c.id) ?? { ordersCount: 0, ordersTotal: 0 }) })) });
}
