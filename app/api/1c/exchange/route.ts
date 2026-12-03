import { perfumeBundleExportPrices } from "@/scripts/perfume-bundle-export.js";
import { NextRequest, NextResponse } from "next/server";
import { insideDir, syncKeyOk } from "@/lib/syncKey";
import { runSync } from "@/lib/syncRunner";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { dropThumbs } from "@/lib/thumb";
import { cmlComment, cmlItemDiscounts, cmlItemSum } from "@/lib/commerceml";
import { MAXMA_ORDER_WHERE, onOrderStatus } from "@/lib/maxmaOrders";
import { DATA_ROOT } from "@/lib/dataDir";
import { notifyOrderStatus } from "@/lib/notify";
import { orderTier } from "@/lib/orderTier";
import { ordersViaOData } from "@/lib/onecOrders";

// Auth: any login + SYNC_API_KEY as password (set in .env)
const COOKIE_NAME = "1C_SESS";
const DATA_DIR = path.join(DATA_ROOT, "1c");

const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const SESSIONS_FILE = path.join(DATA_ROOT, "1c", ".sessions.json");

function loadSessions(): Map<string, number> {
  try {
    const raw = fs.readFileSync(SESSIONS_FILE, "utf8");
    const obj = JSON.parse(raw) as Record<string, number>;
    const now = Date.now();
    // Filter out expired entries while loading
    const entries = Object.entries(obj).filter(([, exp]) => exp > now);
    return new Map(entries);
  } catch {
    return new Map();
  }
}

function saveSessions(sessions: Map<string, number>): void {
  try {
    fs.mkdirSync(path.dirname(SESSIONS_FILE), { recursive: true });
    const obj = Object.fromEntries(sessions);
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify(obj));
  } catch (e) {
    console.error("[exchange] failed to save sessions:", e);
  }
}

function generateSessionToken(): string {
  return crypto.randomBytes(24).toString("hex");
}

function txt(body: string) {
  return new NextResponse(body + "\n", {
    headers: { "Content-Type": "text/plain; charset=windows-1251" },
  });
}

function checkAuth(request: NextRequest): boolean {
  // Cookie-based (after checkauth) — validate against file-persisted session store
  const cookie = request.cookies.get(COOKIE_NAME);
  if (cookie?.value) {
    const sessions = loadSessions();
    const expiry = sessions.get(cookie.value);
    if (expiry && expiry > Date.now()) return true;
    // Clean up expired token
    if (expiry) {
      sessions.delete(cookie.value);
      saveSessions(sessions);
    }
  }

  // Basic auth (used for checkauth step)
  const auth = request.headers.get("Authorization");
  if (auth?.startsWith("Basic ")) {
    const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
    const colonIdx = decoded.indexOf(":");
    const password = decoded.slice(colonIdx + 1);
    return syncKeyOk(password);
  }
  return false;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const type = searchParams.get("type") ?? "";
  const mode = searchParams.get("mode") ?? "";
  console.log(`[exchange] GET type=${type} mode=${mode}`);

  // ── checkauth ────────────────────────────────────────────────────────────
  if (mode === "checkauth") {
    if (!checkAuth(request)) {
      return txt("failure\nНеверный логин или пароль");
    }
    // Generate a fresh random token and persist it to disk
    const sessionToken = generateSessionToken();
    const sessions = loadSessions();
    sessions.set(sessionToken, Date.now() + SESSION_TTL_MS);
    saveSessions(sessions);

    const response = txt(`success\n${COOKIE_NAME}\n${sessionToken}`);
    response.cookies.set(COOKIE_NAME, sessionToken, {
      httpOnly: true,
      path: "/",
      maxAge: 60 * 60 * 24, // 24h
    });
    return response;
  }

  if (!checkAuth(request)) return txt("failure\nНе авторизован");

  // ── init ─────────────────────────────────────────────────────────────────
  if (mode === "init") {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    return txt("zip=no\nfile_limit=104857600"); // 100 MB limit
  }

  // ── import (trigger sync after all files uploaded) ────────────────────
  if (mode === "import") {
    const filename = searchParams.get("filename") ?? "";
    console.log(`[exchange] import triggered for ${filename}`);

    // Run sync when any main XML file is imported
    const isMainXml = ["import.xml", "offers.xml", "customers.xml"].some(
      (f) => filename === f || filename.endsWith(f)
    );
    if (isMainXml) {
      // Если файл в этом сеансе не дошёл (например, nginx отклонил его по размеру),
      // не импортируем старый файл, а сообщаем 1С об ошибке.
      const filePath = path.join(DATA_DIR, path.basename(filename));
      const fresh = fs.existsSync(filePath) && Date.now() - fs.statSync(filePath).mtimeMs < 2 * 60 * 60 * 1000;
      if (!fresh) {
        console.error(`[exchange] import requested for ${filename}, but the file was not received`);
        return txt(`failure\nФайл ${filename} не получен сервером (проверьте размер файла и лимиты)`);
      }
      // Run in background, return success immediately
      runSync("exchange");
    }
    return txt("success");
  }

  // ── sale: query (download orders) ────────────────────────────────────
  if (type === "sale" && mode === "query") {
    // Reuse orders route logic inline
    const { prisma } = await import("@/lib/prisma");
    console.log(`[exchange] sale query: fetching orders with payment/approved status`);

    const PRICE_TYPE_LABELS: Record<string, string> = {
      franchise: "Франшиза",
    wholesale: "Опт",
      big_wholesale: "Крупный опт",
      retail: "Розница",
      discount: "Скидка",
    };
    const priceTypeLabel = (t: string | null) =>
      PRICE_TYPE_LABELS[t ?? ""] ?? t ?? "Опт";

    function escapeXml(s: string) {
      return String(s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    // ORDERS_TO_1C=odata: the site creates the orders in 1С itself (lib/onecOrders.ts) — 1С gets none here,
    // otherwise an order could come twice
    const orders = ordersViaOData() ? [] : await prisma.order.findMany({
      where: { status: { in: ["approved", "payment"] }, oneCExportedAt: null },
      include: { customer: true, items: true },
      orderBy: { createdAt: "desc" },
      take: 500,
    });

    // remembered for «success»: 1C confirms the download without listing the orders
    lastSale = { at: Date.now(), ids: orders.map((o) => o.id) };

    const allProductIds = orders.flatMap((o) => o.items.map((i) => i.productId));
    const products = await prisma.product.findMany({
      where: { id: { in: allProductIds } },
      select: { id: true, guid: true },
    });
    const guidMap = new Map(products.map((p) => [p.id, p.guid]));

    const date = new Date().toISOString().slice(0, 10);
    const docs = orders
      .map((order) => {
        const c = order.customer;
        const time = order.createdAt.toLocaleTimeString("ru-RU", {
          timeZone: "Europe/Moscow",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        });
        const name = escapeXml(c.companyName || c.name || "");
        const itemsXml = perfumeBundleExportPrices(order.items)
          .map(
            (item) => `    <Товар>
      <Ид>${escapeXml(guidMap.get(item.productId) || String(item.productId))}</Ид>
      <Артикул>${escapeXml(item.barcode || "")}</Артикул>
      <Наименование>${escapeXml(item.productName)}</Наименование>
      <БазоваяЕдиница Код="796" НаименованиеПолное="Штука">шт</БазоваяЕдиница>
      <ЦенаЗаЕдиницу>${item.price}</ЦенаЗаЕдиницу>
      <Количество>${item.quantity}</Количество>
      <Сумма>${cmlItemSum(item)}</Сумма>${cmlItemDiscounts(item, order.promoCode, "      ")}
    </Товар>`
          )
          .join("\n");

        return `  <Документ>
    <Ид>${order.id}</Ид>
    <Номер>${order.id}</Номер>
    <Дата>${order.createdAt.toISOString().slice(0, 10)}</Дата>
    <Время>${time}</Время>
    <ХозОперация>Заказ товара</ХозОперация>
    <Роль>Продавец</Роль>
    <Валюта>руб</Валюта>
    <Курс>1</Курс>
    <Сумма>${order.total}</Сумма>
    <Комментарий>${escapeXml(cmlComment(order))}</Комментарий>
    <Контрагенты>
      <Контрагент>
        <Ид>${escapeXml(c.oneCId || `customer-${c.id}`)}</Ид>
        <Наименование>${name}</Наименование>
        <ПолноеНаименование>${name}</ПолноеНаименование>
        ${c.phone ? `<Телефон>${escapeXml(c.phone)}</Телефон>` : ""}
        <Роль>Покупатель</Роль>
      </Контрагент>
    </Контрагенты>
    <Товары>
${itemsXml}
    </Товары>
    <ЗначенияРеквизитов>
      <ЗначениеРеквизита>
        <Наименование>Статус заказа</Наименование>
        <Значение>Новый</Значение>
      </ЗначениеРеквизита>
      <ЗначениеРеквизита>
        <Наименование>ВидЦен</Наименование>
        <Значение>${priceTypeLabel(orderTier({ priceTier: order.priceTier, priceType: order.priceType, customer: c }))}</Значение>
      </ЗначениеРеквизита>
    </ЗначенияРеквизитов>
  </Документ>`;
      })
      .join("\n");

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<КоммерческаяИнформация ВерсияСхемы="2.05" ДатаФормирования="${date}">
${docs}
</КоммерческаяИнформация>`;

    return new NextResponse(xml, {
      headers: { "Content-Type": "application/xml; charset=utf-8" },
    });
  }

  // ── sale: success (1C confirms the orders it has just downloaded) ───────
  if (type === "sale" && mode === "success") {
    await ackOrders(lastSaleIds());
    return txt("success");
  }

  return txt("success");
}

/**
 * The orders given to 1C by the last «sale / query». The standard exchange confirms them with
 * «success» and no list (only some 1C setups send the list): without this they stayed «not exported»
 * and went to 1C again with every exchange.
 */
let lastSale: { at: number; ids: number[] } | null = null;
function lastSaleIds(): number[] {
  const ids = lastSale && Date.now() - lastSale.at < 60 * 60 * 1000 ? lastSale.ids : [];
  lastSale = null;
  return ids;
}

/** Orders 1C confirmed: «Выгружен в 1С», customer notified, MAXMA promo / bonus orders confirmed. */
async function ackOrders(ids: number[]) {
  if (ids.length === 0) return;
  const { prisma } = await import("@/lib/prisma");
  // Promo-code orders this ack moves to "exported" (for the MAXMA confirm below)
  const toConfirm = await prisma.order.findMany({
    where: { id: { in: ids }, status: { not: "exported" }, ...MAXMA_ORDER_WHERE },
    select: { id: true },
  });
  const moved = await prisma.order.findMany({ where: { id: { in: ids }, status: { not: "exported" } }, select: { id: true } });
  await prisma.order.updateMany({
    where: { id: { in: ids } },
    data: { oneCExportedAt: new Date(), status: "exported" },
  });
  void notifyOrderStatus(moved.map((o) => o.id), "exported");
  console.log(`[exchange] acknowledged orders: ${ids.join(", ")}`);
  // MAXMA: confirm promo-code / bonus orders via the queue (tasks saved now, calls in the background)
  if (toConfirm.length) await onOrderStatus(toConfirm.map((o) => o.id), "exported", { background: true });
}

export async function POST(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get("mode") ?? "";
  const type = searchParams.get("type") ?? "";
  console.log(`[exchange] POST type=${type} mode=${mode}`);

  if (!checkAuth(request)) return txt("failure\nНе авторизован");

  // ── file upload ──────────────────────────────────────────────────────────
  if (mode === "file") {
    const filename = searchParams.get("filename") ?? "";
    if (!filename) return txt("failure\nfilename required");

    // Prevent path traversal
    const safeName = filename.replace(/\\/g, "/").replace(/^\/+/, "");
    const dest = path.join(DATA_DIR, safeName);
    if (!insideDir(DATA_DIR, dest)) return txt("failure\nInvalid path");

    fs.mkdirSync(path.dirname(dest), { recursive: true });

    const body = await request.arrayBuffer();
    fs.writeFileSync(dest, Buffer.from(body));
    dropThumbs(DATA_DIR, dest);
    console.log(`[exchange] saved: ${safeName} (${body.byteLength} bytes)`);

    return txt("success");
  }

  // ── sale: success (acknowledge orders) ───────────────────────────────────
  if (type === "sale" && mode === "success") {
    const body = await request.text();
    // Extract order IDs from XML: <Документ><Ид>123</Ид>...
    const ids: number[] = [];
    const regex = /<Ид>(\d+)<\/Ид>/g;
    let match;
    while ((match = regex.exec(body)) !== null) {
      ids.push(parseInt(match[1]));
    }

    // no list in the body (the usual case) → the orders of the last query
    await ackOrders(ids.length > 0 ? ids : lastSaleIds());

    return txt("success");
  }

  return txt("success");
}
