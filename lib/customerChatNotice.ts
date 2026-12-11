import type { Prisma } from "@prisma/client";

// Older confirmations were stored without `automatic: true`. Match only the reserved system line,
// never a customer's sentence that merely mentions confirming an order.
export const CUSTOMER_CONFIRMATION_TEXT = "✅ Клиент подтвердил изменения в заказе";
export const CUSTOMER_CHAT_NOTICE_WHERE: Prisma.OrderMessageWhereInput = {
  source: "customer", isFromPicker: false, userId: null, automatic: false,
  NOT: { text: CUSTOMER_CONFIRMATION_TEXT },
};

export type CustomerActivity = {
  id: number;
  createdAt: string;
  kind: "text" | "image" | "video" | "audio" | "file" | "question" | "change" | "product-request";
  text: string;
  product?: { name: string; variantName: string | null; quantity: number; added: boolean };
};
const compact = (value: unknown, max = 500) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

/** Safe, bounded list text. Attachment URLs, raw JSON and prices never enter the order-card preview. */
export function customerActivity(message: { id: number; text: string; createdAt: Date }): CustomerActivity | null {
  if (message.text === CUSTOMER_CONFIRMATION_TEXT) return null;
  const base = { id: message.id, createdAt: message.createdAt.toISOString() };
  try {
    const card = JSON.parse(message.text);
    if (card && typeof card === "object" && !Array.isArray(card) && typeof card._t === "string") {
      if (card._t === "product-request" && compact(card.name) && Number.isSafeInteger(card.quantity) && card.quantity > 0 && card.quantity <= 10000) {
        return { ...base, kind: "product-request", text: "", product: { name: compact(card.name, 180), variantName: compact(card.variantName, 120) || null, quantity: card.quantity, added: card.added === true } };
      }
      if (card._t === "product-question") return { ...base, kind: "question", text: [compact(card.name, 160), compact(card.question, 320)].filter(Boolean).join(": ") || "Вопрос о товаре" };
      if (card._t === "img") return { ...base, kind: "image", text: "Фото от клиента" };
      if (card._t === "video") return { ...base, kind: "video", text: "Видео от клиента" };
      if (card._t === "audio") return { ...base, kind: "audio", text: "Голосовое сообщение" };
      if (card._t === "file") return { ...base, kind: "file", text: compact(card.name, 180) || "Файл от клиента" };
      if (card._t === "order-change") {
        const lines = Array.isArray(card.lines) ? card.lines.slice(0, 3).map((line: { name?: unknown; text?: unknown }) => line && [compact(line.name, 100), compact(line.text, 100)].filter(Boolean).join(" — ")).filter(Boolean) : [];
        return { ...base, kind: "change", text: compact(lines.join(" · ")) || "Клиент изменил заказ" };
      }
      return { ...base, kind: "text", text: "Сообщение от клиента" };
    }
  } catch { /* ordinary customer text */ }
  return { ...base, kind: "text", text: compact(message.text) };
}
