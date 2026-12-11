import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { CUSTOMER_CHAT_NOTICE_WHERE, CUSTOMER_CONFIRMATION_TEXT, customerActivity, type CustomerActivity } from "./customerChatNotice";

/**
 * Latest customer chat messages per order, for the staff «new message» marks:
 * lastCustomerMessageId / At — the newest genuine customer message or request; confirmations are excluded;
 * lastStaffMessageId — the newest staff reply (a reply after it means someone has seen it).
 * Two grouped queries on the (orderId, source) index.
 */
export type ChatMarks = { lastCustomerMessageId: number | null; lastCustomerMessageAt: string | null; lastStaffMessageId: number | null; customerActivity?: CustomerActivity[]; customerActivityLimit?: number };
export const CUSTOMER_ACTIVITY_LIMIT = 12;

export async function customerChatMarks(orderIds: number[], { preview = false } = {}): Promise<Map<number, ChatMarks>> {
  const out = new Map<number, ChatMarks>();
  if (orderIds.length === 0) return out;
  const [cust, staff] = await Promise.all([
    prisma.orderMessage.groupBy({
      by: ["orderId"],
      where: { ...CUSTOMER_CHAT_NOTICE_WHERE, orderId: { in: orderIds } },
      _max: { id: true, createdAt: true },
    }),
    prisma.orderMessage.groupBy({
      by: ["orderId"],
      where: { orderId: { in: orderIds }, source: "customer", isFromPicker: true, automatic: false },
      _max: { id: true },
    }),
  ]);
  for (const id of orderIds) out.set(id, { lastCustomerMessageId: null, lastCustomerMessageAt: null, lastStaffMessageId: null });
  for (const c of cust) {
    const m = out.get(c.orderId)!;
    m.lastCustomerMessageId = c._max.id ?? null;
    m.lastCustomerMessageAt = c._max.createdAt ? c._max.createdAt.toISOString() : null;
  }
  for (const s of staff) out.get(s.orderId)!.lastStaffMessageId = s._max.id ?? null;
  if (preview) {
    // One batched query, bounded separately for text and product requests in every order. A run of
    // text messages must not hide a request to add products. News polling never loads chat bodies.
    const rows = await prisma.$queryRaw<{ id: number; orderId: number; text: string; createdAt: Date }[]>(Prisma.sql`
      WITH ranked AS (
        SELECT "id", "orderId", "text", "createdAt", ROW_NUMBER() OVER (
          PARTITION BY "orderId", CASE WHEN "text" LIKE '{"_t":"product-request"%' THEN 1 ELSE 0 END
          ORDER BY "id" DESC
        ) AS rank
        FROM "OrderMessage"
        WHERE "orderId" IN (${Prisma.join(orderIds)}) AND "source" = 'customer'
          AND "isFromPicker" = false AND "userId" IS NULL AND "automatic" = false
          AND "text" <> ${CUSTOMER_CONFIRMATION_TEXT}
      )
      SELECT "id", "orderId", "text", "createdAt" FROM ranked WHERE rank <= ${CUSTOMER_ACTIVITY_LIMIT} ORDER BY "id" DESC
    `);
    for (const mark of out.values()) { mark.customerActivity = []; mark.customerActivityLimit = CUSTOMER_ACTIVITY_LIMIT; }
    for (const row of rows) {
      const item = customerActivity(row);
      const mark = out.get(row.orderId);
      if (item && mark) {
        mark.customerActivity?.push(item);
        // A message can arrive between the grouped marks and this preview query.
        if (item.id > (mark.lastCustomerMessageId ?? 0)) { mark.lastCustomerMessageId = item.id; mark.lastCustomerMessageAt = item.createdAt; }
      }
    }
  }
  return out;
}

export const EMPTY_MARKS: ChatMarks = { lastCustomerMessageId: null, lastCustomerMessageAt: null, lastStaffMessageId: null };
