import { createHash } from "crypto";
import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ADMIN_MANAGER, requireStaff } from "../../_auth";
import { staffSeesCustomer } from "@/lib/staffScope";
import { priceOrder, MAX_LINE_QTY, type OrderItemInput } from "@/lib/orderPricing";
import { pricingCustomer } from "@/lib/siteMode";
import { minOrderFor } from "@/lib/pricing";
import { orderDelivery } from "@/lib/delivery";
import { decemberDrawParticipation } from "@/lib/decemberDraw";
import { requestIdOf } from "@/lib/idempotency";
import { orderChanged } from "@/lib/realtime";
import { notifyStaffLater } from "@/lib/staffNotify";

export const dynamic = "force-dynamic";
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const ACTION = "order.create.staff";

/** Quote and create the selected client's real order. Client-supplied prices/status/creator are ignored. */
export async function POST(request: Request) {
  const auth = await requireStaff(ADMIN_MANAGER);
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  const customerId = Number(body?.customerId);
  if (!Number.isSafeInteger(customerId) || customerId <= 0 || !["preview", "create"].includes(body?.action)) return json({ error: "Выберите клиента и действие" }, 400);
  if (!(await staffSeesCustomer(auth.session, customerId))) return json({ error: "Клиент не найден" }, 404);
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer || !customer.isActive || !customer.isApproved) return json({ error: "Клиент должен быть активен и одобрен" }, 400);
  if (!Array.isArray(body.items) || body.items.length > 500) return json({ error: "Добавьте не более 500 позиций" }, 400);
  const items: OrderItemInput[] = [];
  for (const raw of body.items) {
    const id = Number(raw?.id), quantity = Number(raw?.quantity);
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isInteger(quantity) || quantity <= 0 || quantity > MAX_LINE_QTY || (raw.variantName != null && (typeof raw.variantName !== "string" || raw.variantName.length > 300))) return json({ error: `Укажите товар и целое количество от 1 до ${MAX_LINE_QTY}` }, 400);
    items.push({ id, quantity, ...(raw.variantName ? { variantName: raw.variantName } : {}) });
  }
  const pricedCustomer = pricingCustomer(customer, request);
  const client = { id: customer.id, name: customer.name, companyName: customer.companyName, phone: customer.phone, address: customer.address, priceType: pricedCustomer.priceType };
  if (!items.length) return body.action === "preview" ? json({ customer: client, lines: [], total: 0, minimum: 0, quoteToken: null }) : json({ error: "Добавьте товары в заказ" }, 400);
  const requestId = requestIdOf(body);
  if (body.action === "create" && !requestId) return json({ error: "Обновите страницу и повторите создание заказа" }, 400);
  const receiptWhere = { action: ACTION, userId: auth.session.id, AND: [
    { after: { path: ["requestId"], equals: requestId ?? "" } },
    { after: { path: ["customerId"], equals: customerId } },
  ] };
  const repeatResult = (receipt: { after: Prisma.JsonValue } | null) => {
    const value = receipt?.after as { orderId?: number; customerId?: number } | null;
    return value?.orderId && value.customerId === customerId ? { orderId: value.orderId, status: "assembly", repeated: true } : null;
  };
  if (body.action === "create") {
    const repeated = repeatResult(await prisma.adminAuditLog.findFirst({ where: receiptWhere, select: { after: true } }));
    if (repeated) return json(repeated);
  }
  let priced;
  try { priced = await priceOrder(pricedCustomer, items); }
  catch (e) {
    const business = e instanceof Error && !e.name.startsWith("Prisma");
    return json({ error: business ? e.message : "Не удалось рассчитать заказ. Повторите попытку." }, business ? 400 : 503);
  }
  const { lines, tier, pricing, campaign, cardOffer } = priced;
  const pendingPrices = tier === "franchise" && lines.some(l => l.price <= 0 && !l.giftBundleId);
  const minimum = minOrderFor(customer, lines.some(l => l.giftBundleId) ? lines : items, pendingPrices);
  const quoteLines = lines.map((l, i) => ({ ...l, discount: pricing.discounts[i] ?? 0 }));
  const quoteToken = hash({ customerId, priceType: pricedCustomer.priceType, tier, total: pricing.total, minimum,
    lines: quoteLines.map(l => [l.productId, l.quantity, l.variantName, l.price, l.total, l.discount, l.giftRole ?? null]) });
  const quote = { customer: client, lines: quoteLines, tier, total: pricing.total, subtotal: pricing.subtotal, discount: pricing.discount, minimum, pendingPrices, quoteToken };
  if (body.action === "preview") return json(quote);
  if (body.quoteToken !== quoteToken) return json({ error: "Условия заказа изменились. Проверьте обновлённую сумму и повторите создание.", code: "quote_changed", quote }, 409);
  if (pricing.total < minimum) return json({ error: `Минимальная сумма заказа — ${minimum.toLocaleString("ru-RU")} ₽`, minimum }, 400);
  const actor = await prisma.user.findUnique({ where: { id: auth.session.id }, select: { name: true, login: true } });
  const now = new Date();
  try {
    const result = await prisma.$transaction(async tx => {
      // Persistent deduplication, including simultaneous requests and retries after a server restart.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`staff-create:${auth.session.id}:${requestId}`}))::text`;
      const repeated = repeatResult(await tx.adminAuditLog.findFirst({ where: receiptWhere, select: { after: true } }));
      if (repeated) return repeated;
      const fresh = await tx.customer.findUnique({ where: { id: customerId }, select: { updatedAt: true } });
      if (!fresh || fresh.updatedAt.getTime() !== customer.updatedAt.getTime()) throw new Error("CUSTOMER_CHANGED");
      const participation = decemberDrawParticipation(customer.priceType, cardOffer.qualifyingSubtotal, campaign);
      const created = await tx.order.create({ data: {
        customerId, status: "assembly", pickerId: auth.session.id, serviceStartedAt: now,
        serviceManagerId: auth.session.id, serviceManagerName: actor?.name?.trim() || actor?.login || "Менеджер",
        customerConfirmed: false, priceType: customer.priceType, priceTier: tier,
        total: Math.round(pricing.total), discount: Math.round(pricing.discount),
        ...orderDelivery(body, customer.address), comment: typeof body.comment === "string" ? body.comment.trim().slice(0, 2000) || null : null,
        ...(participation ? { promotionParticipation: participation } : {}),
        items: { create: quoteLines.map(({ sku, ...line }) => { void sku; return line; }) },
        statusLogs: { create: { userId: auth.session.id, fromStatus: null, toStatus: "assembly" } },
      }, select: { id: true } });
      await tx.adminAuditLog.create({ data: { userId: auth.session.id, userName: actor?.name || actor?.login || "Менеджер",
        action: ACTION, entity: "order", entityId: String(created.id), summary: "Менеджер создал заказ клиента в разделе «Сборка»",
        after: { requestId, orderId: created.id, customerId, total: Math.round(pricing.total), quoteToken } } });
      return { orderId: created.id, status: "assembly", repeated: false };
    });
    if (!result.repeated) { orderChanged(result.orderId, customerId); notifyStaffLater({ kind: "new-order", orderId: result.orderId }); }
    return json(result, result.repeated ? 200 : 201);
  } catch (e) {
    if (e instanceof Error && e.message === "CUSTOMER_CHANGED") return json({ error: "Карточка клиента изменилась. Пересчитайте заказ.", code: "customer_changed" }, 409);
    console.error("[staff-order] creation failed", e);
    return json({ error: "Не удалось создать заказ. Повторите попытку: повторный запрос не создаст копию." }, 500);
  }
}
