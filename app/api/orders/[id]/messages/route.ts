import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifyCustomerToken } from "@/lib/customerAuth";
import { prisma } from "@/lib/prisma";
import { messageLimiter } from "@/lib/rateLimit";
import { notifyStaffLater } from "@/lib/staffNotify";
import { buildProductRequest, buildProductQuestion, customerChatTextAllowed, isForgedProductRequest, PRODUCT_REQUEST_STATUSES } from "@/lib/productRequest";
import { orderTier } from "@/lib/orderTier";
import { lockedByOrderId } from "@/lib/orderLock";
import { requestIdOf } from "@/lib/idempotency";

async function getCustomer() {
  const cookieStore = await cookies();
  const token = cookieStore.get("auth_token")?.value;
  if (!token) return null;
  const payload = await verifyCustomerToken(token);
  if (!payload?.id) return null;
  return { id: payload.id as number };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const customer = await getCustomer();
  if (!customer) return NextResponse.json({ error: "Не авторизован" }, { status: 401 });

  const { id } = await params;
  const orderId = Number(id);

  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || order.customerId !== customer.id) {
    return NextResponse.json({ error: "Заказ не найден" }, { status: 404 });
  }

  if (new URL(request.url).searchParams.get("unread") === "1") {
    const unread = await prisma.orderMessage.count({
      where: {
        orderId, source: "customer",
        OR: [{ userId: { not: null } }, { isFromPicker: true }],
        ...(order.customerChatSeenAt ? { createdAt: { gt: order.customerChatSeenAt } } : {}),
      },
    });
    return NextResponse.json({ unread }, { headers: { "Cache-Control": "private, no-store" } });
  }

  const msgs = await prisma.orderMessage.findMany({
    where: { orderId, source: "customer" },
    orderBy: { createdAt: "asc" },
    select: { id: true, text: true, userId: true, isFromPicker: true, automatic: true, createdAt: true },
  });

  // the customer has seen the chat (and the order) — on every device: the manager messages up to the
  // newest are read, and so are the notifications that lead to this order
  const lastManager = [...msgs].reverse().find((m) => m.userId !== null || m.isFromPicker)?.createdAt ?? null;
  if (lastManager && (!order.customerChatSeenAt || order.customerChatSeenAt < lastManager)) {
    await prisma.order.update({ where: { id: orderId }, data: { customerChatSeenAt: lastManager } }).catch(() => {});
  }
  await prisma.notification
    .updateMany({ where: { customerId: customer.id, readAt: null, link: `/order/${orderId}` }, data: { readAt: new Date() } })
    .catch(() => {});

  return NextResponse.json({
    messages: msgs.map((m) => ({
      id: m.id,
      text: m.text,
      automatic: m.automatic,
      // staff (userId) or the shop itself — Bitrix comments, the after-hours note (isFromPicker)
      isFromManager: m.userId !== null || m.isFromPicker,
      createdAt: m.createdAt.toISOString(),
    })),
  });
}

async function postMessage(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const customer = await getCustomer();
  if (!customer) return NextResponse.json({ error: "Не авторизован" }, { status: 401 });

  const { id } = await params;
  const orderId = Number(id);

  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || order.customerId !== customer.id) {
    return NextResponse.json({ error: "Заказ не найден" }, { status: 404 });
  }

  const input = await request.json().catch(() => null);
  const body = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as { text?: unknown; requestId?: unknown; productRequest?: { productId: unknown; quantity: unknown; variantName?: unknown }; productQuestion?: { productId: unknown; question: unknown; variantName?: unknown } };
  const requestId = requestIdOf(body);
  if (body.requestId !== undefined && !requestId) return NextResponse.json({ error: "Некорректный идентификатор отправки" }, { status: 400 });
  if (requestId && (body.productRequest || body.productQuestion)) {
    const previous = await prisma.orderMessage.findFirst({ where: { orderId, source: "customer", userId: null, isFromPicker: false, automatic: false, text: { contains: `"clientRequestId":${JSON.stringify(requestId)}` } }, select: { id: true, text: true, createdAt: true } });
    if (previous) return NextResponse.json({ message: { id: previous.id, text: previous.text, isFromManager: false, createdAt: previous.createdAt.toISOString() } });
  }

  // «Добавить товар»: a product card for the manager, built on the server from the product id
  let text = body.text;
  if (body.productRequest && body.productQuestion) return NextResponse.json({ error: "Выберите одно действие с товаром" }, { status: 400 });
  if (body.productQuestion) {
    const who = await prisma.customer.findUnique({ where: { id: customer.id }, select: { priceType: true } });
    const card = await buildProductQuestion({ id: customer.id, priceType: orderTier({ priceTier: order.priceTier, priceType: order.priceType, customer: who }) }, body.productQuestion, order.id);
    if ("error" in card) return NextResponse.json({ error: card.error }, { status: 400 });
    text = JSON.stringify({ ...card, ...(requestId ? { clientRequestId: requestId } : {}) });
  } else if (body.productRequest) {
    if (!PRODUCT_REQUEST_STATUSES.includes(order.status)) {
      return NextResponse.json({ error: "Заказ уже оформлен — добавить товар нельзя. Оформите новый заказ." }, { status: 400 });
    }
    // the price of the order («Опт»: by its sum — discount / wholesale / big wholesale)
    const who = await prisma.customer.findUnique({ where: { id: customer.id }, select: { priceType: true } });
    const card = await buildProductRequest({ id: customer.id, priceType: orderTier({ priceTier: order.priceTier, priceType: order.priceType, customer: who }) }, body.productRequest, order.id);
    if ("error" in card) return NextResponse.json({ error: card.error }, { status: 400 });
    text = JSON.stringify({ ...card, ...(requestId ? { clientRequestId: requestId } : {}) });
  } else if (isForgedProductRequest(text) || (typeof text === "string" && !customerChatTextAllowed(text))) {
    // only the server writes these cards
    return NextResponse.json({ error: "Неверное сообщение" }, { status: 400 });
  }
  if (!text || typeof text !== "string" || text.trim().length === 0) {
    return NextResponse.json({ error: "Пустое сообщение" }, { status: 400 });
  }
  if (text.length > (body.productRequest || body.productQuestion ? 4000 : 2000)) {
    return NextResponse.json({ error: "Сообщение слишком длинное" }, { status: 400 });
  }

  // Rate limit: max 30 messages per customer per 10 minutes
  const rlResult = messageLimiter.check(`msg:${customer.id}`);
  if (!rlResult.ok) {
    return NextResponse.json(
      { error: "Слишком много сообщений. Подождите немного." },
      {
        status: 429,
        headers: { "Retry-After": String(Math.ceil((rlResult.resetAt - Date.now()) / 1000)) },
      }
    );
  }

  const msg = await prisma.orderMessage.create({
    data: {
      orderId,
      text: text.trim(),
      source: "customer",
      // userId stays null — this is a customer message, not staff
    },
  });
  notifyStaffLater({ kind: "chat", orderId, text: msg.text });

  return NextResponse.json({
    message: {
      id: msg.id,
      text: msg.text,
      isFromManager: false,
      createdAt: msg.createdAt.toISOString(),
    },
  });
}

export const POST = lockedByOrderId(postMessage);
