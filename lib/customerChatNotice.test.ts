import { describe, expect, it } from "vitest";
import { customerActivity, CUSTOMER_CONFIRMATION_TEXT } from "./customerChatNotice";
const at = new Date("2026-12-11T10:00:00Z");
const preview = (text: string) => customerActivity({ id: 17, text, createdAt: at });
const card = (data: unknown) => preview(JSON.stringify(data));

describe("staff order-card customer previews", () => {
  it("hides the exact legacy system confirmation but keeps real customer text mentioning confirmation", () => {
    expect(preview(CUSTOMER_CONFIRMATION_TEXT)).toBeNull();
    expect(preview("Я подтвердил заказ, добавьте ещё крем")).toMatchObject({ kind: "text", text: "Я подтвердил заказ, добавьте ещё крем" });
  });
  it("keeps a safe full-phone-independent text snippet without modifying chat history", () => {
    const text = "  Отправите\nсегодня? " + "я".repeat(800);
    const result = preview(text)!; expect(result.text.startsWith("Отправите сегодня?")).toBe(true); expect(result.text.length).toBe(500);
    expect(result.id).toBe(17); expect(result.createdAt).toBe(at.toISOString()); expect(text.length).toBeGreaterThan(500);
  });
  it.each([false, true])("describes product requests with variant, quantity and handled state (%s)", added => {
    expect(card({ _t: "product-request", name: "Тушь", variantName: "Чёрная", quantity: 2, added, price: 500, imagePath: "private.jpg" })).toEqual({ id: 17, createdAt: at.toISOString(), kind: "product-request", text: "", product: { name: "Тушь", variantName: "Чёрная", quantity: 2, added } });
  });
  it.each([-1, 0, 1.5, 10001, "2", true])("does not present malformed quantity %s as a real addition request", quantity => {
    expect(card({ _t: "product-request", name: "Крем", quantity })).toMatchObject({ kind: "text", text: "Сообщение от клиента" });
  });
  it.each([["img", "image", "Фото от клиента"], ["audio", "audio", "Голосовое сообщение"], ["video", "video", "Видео от клиента"], ["file", "file", "Список.pdf"]])("labels %s without exposing attachment URLs", (_t, kind, text) => {
    const result = card({ _t, url: "https://untrusted.test/private", name: "Список.pdf" });
    expect(result).toMatchObject({ kind, text }); expect(JSON.stringify(result)).not.toContain("untrusted.test");
  });
  it("keeps product questions and actual customer edits meaningful", () => {
    expect(card({ _t: "product-question", name: "Крем", question: "Подходит для сухой кожи?" })).toMatchObject({ kind: "question", text: "Крем: Подходит для сухой кожи?" });
    expect(card({ _t: "order-change", lines: [{ name: "Тушь", text: "2 → 3 шт." }] })).toMatchObject({ kind: "change", text: "Тушь — 2 → 3 шт." });
  });
  it("does not leak technical JSON for unknown cards or crash on primitive JSON", () => {
    expect(card({ _t: "unknown", url: "secret" })?.text).toBe("Сообщение от клиента");
    for (const value of [null, 2, [], { normal: "text" }]) expect(() => card(value)).not.toThrow();
  });
});
