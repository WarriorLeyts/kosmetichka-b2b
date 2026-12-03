import { orderSums } from "@/lib/orderPricing";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { logOrderChanges, summarizeRows } from "@/lib/orderChanges";
import { confirmRequest, paymentBlocked, requestConfirmation } from "@/lib/orderConfirm";
import { isMaxmaOrder, loyaltyWarning, promoWarning, recalcOrderLoyalty } from "@/lib/maxmaOrders";
import { notifyLater, notifyOrderStatus } from "@/lib/notify";
import { withOrderLock } from "@/lib/orderLock";

// Битрикс24 вызывает этот endpoint когда сделка переходит в стадию "Оплачен"
// Настройка: CRM → Автоматизация → стадия "Оплачен" → Робот "Вебхук"
// URL: https://kosmetichka-opt.ru/api/bitrix/webhook?secret=ВАШ_СЕКРЕТ
// Параметры:
//   order_id = {=Document:XML_ID}   (может быть пустым — тогда ищем через deal_id)
//   deal_id  = {=Document:ID}

async function bitrixGet(webhookUrl: string, method: string, params: Record<string, any>) {
  const url = new URL(`${webhookUrl}${method}.json`);
  for (const [key, val] of Object.entries(params)) {
    url.searchParams.set(key, String(val));
  }
  const res = await fetch(url.toString());
  return res.json();
}

async function bitrixPost(webhookUrl: string, method: string, body: object): Promise<any> {
  const res = await fetch(`${webhookUrl}${method}.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

// Извлечь штрихкод из названия товара вида "Название товара (штрихкод)"
function extractBarcode(productName: string): string | null {
  const match = productName.match(/\((\d{8,14})\)\s*$/);
  return match ? match[1] : null;
}

export async function POST(request: NextRequest) {
  // Проверка секретного токена
  const secret = request.nextUrl.searchParams.get("secret");
  const expectedSecret = process.env.BITRIX_WEBHOOK_SECRET;

  if (!expectedSecret || secret !== expectedSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let orderId: number | null = null;
  let dealId: number | null = null;

  try {
    const contentType = request.headers.get("content-type") || "";
    let params: Record<string, string> = {};

    if (contentType.includes("application/json")) {
      params = await request.json();
    } else {
      const text = await request.text();
      const sp = new URLSearchParams(text);
      sp.forEach((v, k) => { params[k] = v; });
    }

    // Read from POST body first, then fall back to URL query params
    const qOrderId = request.nextUrl.searchParams.get("order_id");
    const qDealId  = request.nextUrl.searchParams.get("deal_id");

    orderId = Number(params.order_id || params.XML_ID || qOrderId) || null;
    dealId  = Number(params.deal_id  || params.ID     || qDealId)  || null;
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const webhookUrl = process.env.BITRIX_WEBHOOK_URL;

  // If we have a dealId but no orderId — look it up via Bitrix deal XML_ID / TITLE
  if (!orderId && dealId && webhookUrl) {
    try {
      const dealRes = await bitrixGet(webhookUrl, "crm.deal.get", { id: dealId });
      const deal = dealRes.result;
      if (deal?.XML_ID) orderId = Number(deal.XML_ID) || null;
      if (!orderId && deal?.TITLE) {
        const match = deal.TITLE.match(/№(\d+)/);
        if (match) orderId = Number(match[1]) || null;
      }
    } catch {
      // Bitrix call failed
    }
  }

  if (!orderId) {
    return NextResponse.json({ error: "order_id не определён" }, { status: 400 });
  }

  const siteOrderId = orderId;
  return withOrderLock(siteOrderId, () => syncOrder(siteOrderId, dealId, webhookUrl));
}

async function syncOrder(orderId: number, dealId: number | null, webhookUrl: string | undefined) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { items: true },
  });

  if (!order) {
    return NextResponse.json({ error: `Заказ №${orderId} не найден` }, { status: 404 });
  }

  // An old Bitrix webhook must not resume or edit an order paused by its manager.
  if (order.status === "no_contact") return NextResponse.json({ ok: true, orderId, skipped: "no_contact" });

  // ── Синхронизация товаров из Битрикса ──────────────────────────────────────
  if (webhookUrl && dealId) {
    try {
      const rowsRes = await bitrixGet(webhookUrl, "crm.deal.productrows.get", { id: dealId });
      const rows: any[] = rowsRes.result || [];

      if (rows.length > 0) {
        // Match order items by barcode (from name) OR by exact product name (fallback)
        const orderItemsByBarcode = new Map(
          order.items.filter((i) => i.barcode).map((item) => [item.barcode!, item])
        );
        const orderItemsByName = new Map(
          order.items.map((item) => [item.productName.trim().toLowerCase(), item])
        );
        const updatedIds = new Set<number>();

        let newTotal = 0;
        let itemsChanged = false;

        for (const row of rows) {
          const rowName   = String(row.PRODUCT_NAME || "").trim();
          const price     = Math.round(Number(row.PRICE)    || 0);
          const quantity  = Math.round(Number(row.QUANTITY) || 1);
          const barcode   = extractBarcode(rowName);
          // Name without barcode suffix, lowercased for matching
          const cleanName = rowName.replace(/\s*\(\d{8,14}\)\s*$/, "").trim().toLowerCase();

          const orderItem =
            (barcode ? orderItemsByBarcode.get(barcode) : null) ??
            orderItemsByName.get(cleanName) ??
            orderItemsByName.get(rowName.toLowerCase()) ??
            null;

          if (!orderItem || orderItem.giftBundleId || updatedIds.has(orderItem.id)) continue;
          updatedIds.add(orderItem.id);

          if (price > 0 && quantity > 0) {
            await prisma.orderItem.update({
              where: { id: orderItem.id },
              data: {
                price,
                quantity,
                total: price * quantity,
              },
            });
            newTotal += price * quantity;
            if (price !== orderItem.price || quantity !== orderItem.quantity) itemsChanged = true;
          } else {
            newTotal += orderItem.price * orderItem.quantity;
          }
        }

        if (itemsChanged) {
          // quantities / prices changed by the manager in Bitrix24 — logged so the customer sees them
          const after = await prisma.orderItem.findMany({ where: { orderId } });
          const rows = await logOrderChanges(orderId, "staff", "Битрикс24", order.items, after);
          // the customer has to confirm these changes before the order is «Заказ оформлен»
          if (rows.length > 0) {
            await requestConfirmation(orderId);
            notifyLater(order.customerId, {
              kind: "order",
              title: `Менеджер изменил заказ №${orderId} — подтвердите`,
              body: `${summarizeRows(rows, 5)}\nОткройте заказ и нажмите «Подтвердить».`,
              link: `/order/${orderId}`,
            });
          }
        }

        if (order.items.some(i => i.giftBundleId)) newTotal = orderSums(await prisma.orderItem.findMany({ where: { orderId } })).total;
        if (isMaxmaOrder(order)) {
          // MAXMA recalculates the promo discount / bonuses for the new items
          if (itemsChanged) {
            const loyalty = await recalcOrderLoyalty(orderId);
            const warning = [promoWarning(loyalty?.promo), loyaltyWarning(loyalty)].filter(Boolean).join(" ");
            console.log(
              `[Bitrix webhook] Заказ №${orderId} — товары обновлены, промокод: ${loyalty?.promo?.status ?? "-"}, ` +
                `бонусы: ${loyalty?.bonuses ? `−${loyalty.bonuses.applied} +${loyalty.bonuses.collected}` : "-"}` +
                (warning ? ` (${warning})` : "")
            );
          }
        } else if (newTotal > 0) {
          await prisma.order.update({
            where: { id: orderId },
            data: { total: newTotal },
          });
          console.log(`[Bitrix webhook] Заказ №${orderId} — товары обновлены, итог: ${newTotal} ₽`);
        }
      }
    } catch (err) {
      console.error("[Bitrix webhook] Ошибка синхронизации товаров:", err);
    }
  }

  // ── Обновить статус и сохранить dealId ────────────────────────────────────
  // Staff changes the customer hasn't confirmed yet: not «Заказ оформлен» but «Консультация» —
  // the customer gets «подтвердите изменения», the order moves on after his confirmation.
  const fresh = await prisma.order.findUnique({ where: { id: orderId }, select: { confirmRequestedAt: true, customerConfirmed: true } });
  const toStatus = !fresh || paymentBlocked(fresh) ? "consultation" : "payment";
  await prisma.order.update({
    where: { id: orderId },
    data: {
      status: toStatus,
      ...(toStatus === "consultation" && !fresh?.confirmRequestedAt ? confirmRequest() : {}),
      ...(dealId ? { bitrixDealId: dealId } : {}),
    },
  });

  console.log(`[Bitrix webhook] Заказ №${orderId} → ${toStatus}${dealId ? ` (deal ${dealId})` : ""}${toStatus === "consultation" ? " — ждём подтверждения клиента" : ""}`);
  if (order.status !== toStatus) void notifyOrderStatus(orderId, toStatus);

  return NextResponse.json({ ok: true, orderId, status: toStatus });
}
