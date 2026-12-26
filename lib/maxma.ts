/**
 * MAXMA loyalty API (the same account 1C works with).
 * Env: MAXMA_API_KEY (X-Processing-Key), MAXMA_API_URL (default https://api.maxma.com),
 *      MAXMA_CASHBACK — cashback % by level name, e.g. «Базовый:3,VIP:5».
 * The key never leaves the server.
 */

export class MaxmaError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly notFound = false,
    /** What happened, for logs / admin («v2/set-order: HTTP 400 {...}»); never shown to customers */
    public readonly detail?: string,
    public readonly apiCode?: number
  ) {
    super(message);
  }
}

export function maxmaConfigured() {
  return Boolean(process.env.MAXMA_API_KEY);
}

async function call<T>(method: string, body: unknown): Promise<T> {
  const key = process.env.MAXMA_API_KEY;
  if (!key) throw new MaxmaError("not_configured", 503);
  const base = (process.env.MAXMA_API_URL || "https://api.maxma.com").replace(/\/+$/, "");
  const url = /^https?:\/\//.test(base) ? base : `https://${base}`;
  let res: Response;
  try {
    res = await fetch(`${url}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Processing-Key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
  } catch (e) {
    const why = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "нет ответа за 8 с" : "сеть недоступна";
    throw new MaxmaError("unavailable", 502, false, `${method}: ${why}`);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = await res.json().catch(() => null);
  if (!res.ok || data?.errorCode || data?.error) {
    const text = JSON.stringify(data ?? "");
    const notFound = res.status === 404 || /not.?found|не найден|ClientNotFound|CardNotFound/i.test(text);
    if (!notFound) console.error(`[maxma] ${method}`, res.status, text.slice(0, 300));
    const apiCode = Number(data?.error?.code ?? data?.errorCode) || undefined;
    throw new MaxmaError(notFound ? "not_found" : "unavailable", notFound ? 404 : 502, notFound, `${method}: HTTP ${res.status} ${text.slice(0, 200)}`, apiCode);
  }
  return data as T;
}

export type LoyaltyCard = {
  number: string; // card number = barcode
  name: string;
  level: string | null;
  cashback: string | null;
  bonuses: number;
  pendingBonuses: number;
  phone: string | null; // as MAXMA stores it — server-side only, never sent to the app
};

function cashbackFor(level: string | null): string | null {
  if (!level) return null;
  for (const pair of (process.env.MAXMA_CASHBACK ?? "").split(",")) {
    const [name, pct] = pair.split(":").map((s) => s?.trim());
    if (name && pct && name.toLowerCase() === level.toLowerCase()) return `${pct}%`;
  }
  return null;
}

/** Digits of a Russian phone → +7XXXXXXXXXX, or null. */
export function maxmaPhone(value: string): string | null {
  if (String(value).trim().startsWith("+") && !String(value).trim().startsWith("+7")) return null;
  const d = String(value).replace(/\D/g, "");
  if (d.length === 11 && (d.startsWith("7") || d.startsWith("8"))) return "+7" + d.slice(1);
  if (d.length === 10) return "+7" + d;
  return null;
}

/** Client by phone or card number; null when MAXMA has no such client / card. */
export async function findCard(by: { phoneNumber?: string; card?: string }): Promise<LoyaltyCard | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data: any = await call("get-balance", by);
    const c = data?.client ?? {};
    const number = String(c.cardString || c.card || "").trim();
    if (!number) return null;
    const level: string | null = data?.level?.name ?? null;
    return {
      number,
      name: String(c.fullName || [c.surname, c.name, c.patronymicName].filter(Boolean).join(" ")).trim(),
      level,
      cashback: cashbackFor(level),
      bonuses: Number(c.bonuses) || 0,
      pendingBonuses: Number(c.pendingBonuses) || 0,
      phone: c.phoneNumber ? String(c.phoneNumber) : null,
    };
  } catch (e) {
    if (e instanceof MaxmaError && e.notFound) return null;
    throw e;
  }
}

/** MAXMA texts the client a code (to the phone in their MAXMA profile) and returns it to us. */
export async function sendCode(card: string): Promise<{ code: string; expiresAt: number }> {
  const r = await call<{ code: string; expiresAt?: string }>("send-confirmation-code", { card });
  if (!r?.code) throw new MaxmaError("unavailable", 502);
  const exp = r.expiresAt ? Date.parse(r.expiresAt) : NaN;
  return { code: String(r.code), expiresAt: Number.isFinite(exp) ? exp : Date.now() + 10 * 60_000 };
}

/** «+7 *** ***-12-34» */
export function maskPhone(phone: string | null): string | null {
  const d = (phone ?? "").replace(/\D/g, "");
  if (d.length < 4) return null;
  return `+7 *** ***-${d.slice(-4, -2)}-${d.slice(-2)}`;
}

/** What the app gets: everything except the phone stored in MAXMA. */
export function publicCard(c: LoyaltyCard) {
  const { number, name, level, cashback, bonuses, pendingBonuses } = c;
  return { number, name, level, cashback, bonuses, pendingBonuses };
}

/** Staff-only profile: never pass this through publicCard or a customer response. */
export type StaffLoyaltyCard = Omit<LoyaltyCard, "bonuses" | "pendingBonuses"> & {
  bonuses: number | null; pendingBonuses: number | null;
  email: string | null; birthdate: string | null; gender: number | null; externalId: string | null;
};
const finiteBonus = (value: unknown): number | null => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)) ? Number(value) : null;
const maxmaText = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim().slice(0, 500) : null;
export async function findStaffCard(by: { phoneNumber?: string; card?: string }): Promise<StaffLoyaltyCard | null> {
  try {
    const data = await call<{ client?: Record<string, unknown>; level?: { name?: string } }>("get-balance", by);
    const c = data?.client;
    if (!c) return null;
    const number = String(c.cardString || c.card || "").trim();
    if (!number) return null;
    const level = maxmaText(data.level?.name);
    return { number, name: maxmaText(c.fullName) || [c.surname, c.name, c.patronymicName].map(maxmaText).filter(Boolean).join(" "),
      phone: maxmaText(c.phoneNumber), email: maxmaText(c.email), birthdate: maxmaText(c.birthdate),
      gender: c.gender === 1 || c.gender === 2 ? c.gender : null, externalId: maxmaText(c.externalId),
      bonuses: finiteBonus(c.bonuses), pendingBonuses: finiteBonus(c.pendingBonuses), level, cashback: cashbackFor(level) };
  } catch (e) {
    if (e instanceof MaxmaError && e.notFound) return null;
    throw e;
  }
}

export type BonusHistoryItem = { at: string | null; amount: number | null; operation: string; title: string; detail: string | null; reference: string | null };
const BONUS_TITLES: Record<string, string> = {
  OPERATION_APPLIED: "Оплата покупки", OPERATION_COLLECTED: "Начисление за покупку", OPERATION_EXPIRED: "Сгорание бонусов",
  OPERATION_REFUNDED: "Возврат списанных бонусов", OPERATION_CANCELLED: "Отмена начисления", OPERATION_RECEIVED: "Начисление по акции",
  OPERATION_RECALLED: "Отзыв бонусов", OPERATION_APPLY_REVERTED: "Отмена списания", OPERATION_COLLECT_REVERTED: "Отмена начисления",
  OPERATION_COLLECTED_FRIEND: "Начисление за покупку друга",
};
export async function getBonusHistory(card: string, offset = 0): Promise<{ items: BonusHistoryItem[]; total: number; hasMore: boolean }> {
  const data = await call<{ history: Record<string, unknown>[]; pagination?: { total?: number } }>("get-bonus-history", { client: { card }, pagination: { limit: 30, offset } });
  if (!Array.isArray(data?.history)) throw new MaxmaError("unavailable", 502);
  const items = data.history.map(e => {
    const operation = maxmaText(e.operation) || "";
    const extra = e[operation] && typeof e[operation] === "object" ? e[operation] as Record<string, unknown> : {};
    const at = maxmaText(e.at);
    return { at: at && Number.isFinite(Date.parse(at)) ? at : null, amount: finiteBonus(e.amount), operation,
      title: maxmaText(e.operationName) || BONUS_TITLES[operation] || "Операция MAXMA", detail: maxmaText(extra.actionName),
      reference: maxmaText(extra.purchaseId) || maxmaText(extra.returnId) };
  });
  const total = Math.max(offset + items.length, finiteBonus(data.pagination?.total) ?? offset + items.length);
  return { items, total, hasMore: offset + items.length < total && items.length > 0 };
}

// ── Promo codes (v2 calculate-purchase / set-order) ─────────────────────────

/** What a promo calculation needs from a priced cart line. */
export type PromoLine = { noApplyBonuses?: boolean; sku: string; productName: string; price: number; quantity: number; total: number };

export type PromoResult = {
  applied: boolean;
  name?: string;
  /** MAXMA's reason when the code was not applied */
  error?: string;
  /** Promo discount, whole roubles (rounded down) */
  discount: number;
  /** Per-line discount, whole roubles, same order as the input; sums exactly to `discount` */
  lines: number[];
};

/** v2 calculationQuery for the cart: only the promo code counts — no bonuses, no offers. */
export function promoCalculationQuery(lines: PromoLine[], code: string, phone?: string | null) {
  const client = phone ? maxmaPhone(phone) : null;
  return {
    ...(client ? { client: { phoneNumber: client } } : {}),
    shop: { code: "online", name: "Интернет-магазин" },
    rows: lines.map((l, i) => ({
      id: String(i),
      product: { sku: l.sku, title: l.productName, blackPrice: l.price },
      qty: l.quantity,
      noOffer: true, // only the promo code: no automatic offers
    })),
    promocode: code,
    applyBonuses: 0,
    collectBonuses: 0,
  };
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * Splits MAXMA's promo discount into whole roubles: floor per line, then the remainder
 * (up to floor of the summary promo discount) goes 1 ₽ at a time to the lines with the
 * largest fractional parts. A line discount never exceeds its line total.
 */
export function splitPromoDiscount(rowAmounts: number[], summaryAmount: number | null, lineTotals: number[]) {
  const floor = (x: number) => Math.floor(x + 1e-6); // 99.9999999 from float math is 100
  const raw = rowAmounts.map((a, i) => Math.min(num(a), lineTotals[i]));
  const parts = raw.map(floor);
  const rawSum = raw.reduce((s, a) => s + a, 0);
  const cap = lineTotals.reduce((s, t) => s + t, 0);
  const target = Math.min(floor(summaryAmount != null ? num(summaryAmount) : rawSum), cap);
  let rest = target - parts.reduce((s, a) => s + a, 0);
  if (rest > 0) {
    const order = raw
      .map((a, i) => ({ i, frac: a - floor(a), share: a }))
      .sort((x, y) => y.frac - x.frac || y.share - x.share);
    // Round-robin until the remainder is placed (lines with share first, then any line with room)
    for (const pass of [0, 1]) {
      for (const { i, share } of order) {
        if (rest <= 0) break;
        if (pass === 0 && share <= 0) continue;
        const room = lineTotals[i] - parts[i];
        const add = Math.min(room, pass === 0 ? 1 : rest);
        if (add > 0) {
          parts[i] += add;
          rest -= add;
        }
      }
    }
  }
  const discount = parts.reduce((s, a) => s + a, 0);
  return { discount, lines: parts };
}

/**
 * Validates and calculates a promo code for the cart via MAXMA v2/calculate-purchase.
 * Only the promocode part of MAXMA's discounts is used. Throws MaxmaError (503 not
 * configured / 502 unavailable).
 */
export async function calcPromo(lines: PromoLine[], code: string, customerPhone?: string | null): Promise<PromoResult> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let data: any;
  try {
    data = await call("v2/calculate-purchase", { calculationQuery: promoCalculationQuery(lines, code, customerPhone) });
  } catch (e) {
    // A phone MAXMA doesn't know must not block the code: calculate anonymously
    if (e instanceof MaxmaError && e.notFound && customerPhone) {
      data = await call("v2/calculate-purchase", { calculationQuery: promoCalculationQuery(lines, code, null) });
    } else {
      throw e;
    }
  }
  const r = data?.calculationResult;
  if (!r) throw new MaxmaError("unavailable", 502);
  return parsePromo(r, lines);
}

export async function confirmOrder(orderId: number) {
  await call("confirm-order", { orderId: `site-${orderId}` });
}

export async function cancelOrder(orderId: number) {
  await call("cancel-order", { orderId: `site-${orderId}` });
}

type LoyaltyHistoryEntry = { orderId?: string; txid?: string; orderStatus?: string; shop?: { code: string; name: string }; rows?: { sku: string; qty: number }[]; OPERATION_REFUNDED?: { returnId?: string }; OPERATION_CANCELLED?: { returnId?: string } };
async function lookupLoyaltyHistory(client: Exclude<ClientRef, null>, method: string, matches: (entry: LoyaltyHistoryEntry) => boolean): Promise<LoyaltyHistoryEntry | null> {
  for (let offset = 0; ; offset += 100) {
    const data = await call<{ history: LoyaltyHistoryEntry[]; pagination: { total: number } }>(method, { client, pagination: { limit: 100, offset } });
    if (!Array.isArray(data.history)) throw new MaxmaError("unavailable", 502, false, `${method}: missing history`);
    const found = data.history.find(matches);
    if (found) return found;
    if (data.history.length < 100 || offset + data.history.length >= (data.pagination?.total ?? Infinity)) return null;
  }
}

export async function maxmaOrderStatus(orderId: number, client: Exclude<ClientRef, null>) {
  return (await lookupLoyaltyHistory(client, "get-purchase-history", p => p.orderId === `site-${orderId}` || p.txid === `site-${orderId}`))?.orderStatus ?? null;
}

/** /cancel-order cannot undo a confirmed order (MAXMA error 32). Use /apply-return instead.
 * Official protocol: https://api.maxma.com/openapi.yaml — applyReturnRequest.
 * The purchase's original rows come from MAXMA, so later catalogue/card/price changes cannot alter the return.
 */
export async function reverseProcessedOrder(orderId: number, client: Exclude<ClientRef, null>, executedAt: Date) {
  const purchaseId = `site-${orderId}`;
  const refundId = `${purchaseId}-refusal`;
  const purchase = await lookupLoyaltyHistory(client, "get-purchase-history", (p) => p.orderId === purchaseId || p.txid === purchaseId);
  if (purchase?.orderStatus === "STATUS_CANCELLED") return;
  if (purchase?.orderStatus !== "STATUS_CONFIRMED") throw new MaxmaError("unavailable", 502, false, `Cannot verify processed order ${purchaseId}`);
  const alreadyReturned = () => lookupLoyaltyHistory(client, "get-bonus-history", (e) => e.OPERATION_REFUNDED?.returnId === refundId || e.OPERATION_CANCELLED?.returnId === refundId);
  if (await alreadyReturned()) return;
  const counts = new Map<string, number>();
  for (const row of purchase.rows ?? []) {
    if (!row.sku || !Number.isFinite(row.qty) || row.qty <= 0) throw new MaxmaError("unavailable", 502, false, `Invalid original rows for ${purchaseId}`);
    counts.set(row.sku, (counts.get(row.sku) ?? 0) + row.qty);
  }
  if (!counts.size || !purchase.shop?.code || !purchase.shop.name) throw new MaxmaError("unavailable", 502, false, `Missing original rows/shop for ${purchaseId}`);
  try {
    const result = await call<{ confirmation?: { refundId?: string } }>("apply-return", { transaction: { id: refundId, executedAt: executedAt.toISOString().replace(/\.\d{3}Z$/, "+00:00"), purchaseId,
      shopCode: purchase.shop.code, shopName: purchase.shop.name,
      items: [...counts].map(([sku, itemCount]) => ({ sku, itemCount })),
    } });
    if (result.confirmation?.refundId !== refundId) throw new MaxmaError("unavailable", 502, false, `Missing refund confirmation ${refundId}`);
  } catch (e) {
    // A lost response may follow a successful refund. Verify its stable ID before retrying.
    if (await alreadyReturned()) return;
    throw e;
  }
}

// ── Bonuses + promo code in one calculation (v2/calculate-purchase) ─────────

/** Customer fields the loyalty calculation needs. */
export type LoyaltyCustomer = {
  phone?: string | null;
  /** Linked MAXMA card (Customer.loyaltyCard) */
  loyaltyCard?: string | null;
  priceType?: string | null;
};

/**
 * Retail buyers — bonus card («Розница») and discount card («Скидка») — get MAXMA bonuses;
 * wholesale and big wholesale never do.
 */
export function bonusPriceType(priceType: string | null | undefined): boolean {
  if (!bonusesOn()) return false;
  return priceType === "retail" || priceType === "discount";
}

/**
 * MAXMA bonuses are switched off for now (owner's decision): neither spent nor accrued — orders go
 * to MAXMA without the card (promo codes still work by phone). On again: MAXMA_BONUSES=on in .env.
 */
export function bonusesOn(): boolean {
  return process.env.MAXMA_BONUSES === "on";
}

/** Bonuses may be spent (and are accrued) only for retail buyers with a linked card. */
export function canSpendBonuses(c: LoyaltyCustomer | null | undefined): boolean {
  return Boolean(c?.loyaltyCard?.trim()) && bonusPriceType(c?.priceType);
}

export const BONUS_SPEND_FORBIDDEN = "Списание бонусов доступно только розничным покупателям с картой";

export type LoyaltyBonuses = {
  /** Client's available bonuses (null when MAXMA didn't tell) */
  balance: number | null;
  /** How many bonuses MAXMA allows to spend on this cart */
  maxToApply: number;
  /** Bonuses spent = ₽ discount, whole roubles; equals Σ bonusLines */
  applied: number;
  /** Bonuses MAXMA will accrue for this purchase */
  collected: number;
  /** MAXMA's note about spending (e.g. not enough bonuses) */
  error?: string;
};

export type LoyaltyResult = {
  /** null when no promo code was given */
  promo: PromoResult | null;
  /** null when the customer has no linked card (or MAXMA doesn't know it) */
  bonuses: LoyaltyBonuses | null;
  /** Per-line bonus discount, whole roubles, same order as the input */
  bonusLines: number[];
};

export type LoyaltyOptions = {
  /** Internal ID for an existing order only. MAXMA includes its reserved balance in the quote. */
  reservationOrderId?: number;
  customer: LoyaltyCustomer;
  lines: PromoLine[];
  promocode?: string | null;
  /** Bonuses the customer wants to spend (capped by MAXMA's maxToApply) */
  applyBonuses?: number;
  /** Spending allowed (default: canSpendBonuses(customer)); otherwise applyBonuses is forced to 0 */
  spendAllowed?: boolean;
  /** Also fetch the client's balance (get-balance) when MAXMA's result doesn't include it */
  withBalance?: boolean;
};

type ClientRef = { card: string } | { phoneNumber: string } | null;

function clientRef(c: LoyaltyCustomer): ClientRef {
  // bonuses (spending AND accrual) only for retail buyers (bonus or discount card); wholesale /
  // big wholesale orders go without the card, so MAXMA neither reserves nor accrues anything for them
  const card = bonusPriceType(c.priceType) ? c.loyaltyCard?.trim() : "";
  if (card) return { card };
  // No card: the phone identifies the client for the promo code only (as before), no bonuses
  const phone = c.phone ? maxmaPhone(c.phone) : null;
  return phone ? { phoneNumber: phone } : null;
}

/** Whole number ≥ 0 of bonuses to spend (bad input → 0). */
export function bonusAmount(v: unknown): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// Keep the full basket for accrual and promo codes. Only ordinary rows can fund spending.
function spendLimit(lines: PromoLine[], promo: number[] = []) {
  if (!lines.some(l => l.noApplyBonuses)) return Infinity;
  return lines.reduce((sum, l, i) => sum + (l.noApplyBonuses ? 0 :
    Math.max(0, Math.floor(l.total - (promo[i] ?? 0)))), 0);
}

/** v2 calculationQuery: promo code and/or bonuses; rows without automatic offers. */
export function loyaltyCalculationQuery(
  lines: PromoLine[],
  q: { client: ClientRef; promocode?: string | null; applyBonuses: number; collect: boolean }
) {
  const withCard = Boolean(q.client && "card" in q.client);
  return {
    ...(q.client ? { client: q.client } : {}),
    shop: { code: "online", name: "Интернет-магазин" },
    rows: lines.map((l, i) => ({
      id: String(i),
      product: { sku: l.sku, title: l.productName, blackPrice: l.price },
      qty: l.quantity,
      ...(l.noApplyBonuses ? { noApplyBonuses: true } : {}),
      noOffer: true, // only promo code / bonuses: no automatic offers
    })),
    ...(q.promocode ? { promocode: q.promocode } : {}),
    applyBonuses: withCard ? Math.min(bonusAmount(q.applyBonuses), spendLimit(lines)) : 0,
    collectBonuses: withCard && q.collect ? "auto" : 0,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parsePromo(r: any, lines: PromoLine[]): PromoResult {
  const p = r.promocode ?? {};
  const none = lines.map(() => 0);
  if (!p.applied) {
    return { applied: false, name: p.name || undefined, error: String(p.error?.description || "Промокод не применён"), discount: 0, lines: none };
  }
  const byId = new Map<string, number>();
  for (const row of Array.isArray(r.rows) ? r.rows : []) byId.set(String(row?.id), num(row?.discounts?.promocode));
  const summary = r.summary?.discounts?.promocode;
  const split = splitPromoDiscount(
    lines.map((_, i) => byId.get(String(i)) ?? 0),
    summary != null ? num(summary) : null,
    lines.map((l) => l.total)
  );
  return { applied: true, name: p.name || undefined, ...split };
}

/**
 * Per-line bonus discount in whole roubles (same floor + remainder rule as the promo code),
 * never more than what is left of a line after its promo discount, never more than `applied`.
 */
export function splitBonusDiscount(rowAmounts: number[], applied: number, lineTotals: number[], promoLines: number[]) {
  const room = lineTotals.map((t, i) => Math.max(0, t - (promoLines[i] ?? 0)));
  return splitPromoDiscount(rowAmounts, Math.max(0, Math.floor(applied)), room);
}

/**
 * One v2/calculate-purchase for the cart, like the shop's cash desks: promo code (if any),
 * bonuses to spend (only with spending allowed, capped by MAXMA's maxToApply) and accrual
 * («auto») for a linked card. MAXMA decides how promo + bonuses combine. A linked card MAXMA
 * doesn't know → calculated anonymously (bonuses null). Throws MaxmaError (503 / 502).
 */
export async function calcLoyalty(o: LoyaltyOptions): Promise<LoyaltyResult> {
  const { lines } = o;
  const promocode = o.promocode?.trim() || null;
  const spendAllowed = o.spendAllowed ?? canSpendBonuses(o.customer);
  let requested = spendAllowed ? Math.min(bonusAmount(o.applyBonuses), spendLimit(lines)) : 0;
  let client = clientRef(o.customer);
  const card = client && "card" in client ? client.card : null;

  // Balance in parallel (only needed for the cart UI)
  const balanceP: Promise<number | null> =
    card && o.withBalance
      ? findCard({ card }).then((c) => (c ? c.bonuses : null)).catch(() => null)
      : Promise.resolve(null);

  const run = (apply: number) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    call<any>("v2/calculate-purchase", {
      ...(o.reservationOrderId != null ? { orderId: `site-${o.reservationOrderId}` } : {}),
      calculationQuery: loyaltyCalculationQuery(lines, { client, promocode, applyBonuses: apply, collect: true }),
    });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let data: any;
  try {
    data = await run(requested);
  } catch (e) {
    // A card / phone MAXMA doesn't know must not block the purchase: calculate anonymously
    if (o.reservationOrderId == null && e instanceof MaxmaError && e.notFound && client) {
      client = null;
      requested = 0;
      data = await run(0);
    } else {
      throw e;
    }
  }
  let r = data?.calculationResult;
  if (!r) throw new MaxmaError("unavailable", 502);

  const withCard = Boolean(client && "card" in client);
  // Asked for more than MAXMA allows (it may refuse instead of capping): ask again with its maximum
  if (withCard && requested > 0) {
    const max = Math.max(0, Math.floor(num(r.bonuses?.maxToApply)));
    const applied = Math.floor(num(r.bonuses?.applied));
    if (requested > max && applied < max) {
      requested = max;
      const again = (await run(requested))?.calculationResult;
      if (!again) throw new MaxmaError("unavailable", 502);
      r = again;
    }
  }

  const promo = promocode ? parsePromo(r, lines) : null;
  const none = lines.map(() => 0);
  if (!withCard) {
    await balanceP;
    return { promo, bonuses: null, bonusLines: none };
  }

  const b = r.bonuses ?? {};
  const promoLines = promo?.applied ? promo.lines : none;
  let bonusLines = none;
  let applied = 0;
  if (requested > 0) {
    const want = Math.min(requested, Math.floor(num(b.applied)));
    const byId = new Map<string, number>();
    for (const row of Array.isArray(r.rows) ? r.rows : []) byId.set(String(row?.id), num(row?.discounts?.bonuses));
    const totals = lines.map(l => l.noApplyBonuses ? 0 : l.total);
    const split = splitBonusDiscount(lines.map((_, i) => byId.get(String(i)) ?? 0),
      Math.min(want, spendLimit(lines, promoLines)), totals, promoLines);
    bonusLines = split.lines;
    applied = split.discount;
  }
  const fromCalc = r.clientBonuses?.available ?? data?.clientBonuses?.available;
  const balance = fromCalc != null && Number.isFinite(Number(fromCalc)) ? Number(fromCalc) : await balanceP;
  return {
    promo,
    bonuses: {
      balance,
      maxToApply: spendAllowed ? Math.min(spendLimit(lines, promoLines), Math.max(0, Math.floor(num(b.maxToApply)))) : 0,
      applied,
      collected: Math.max(0, Math.floor(num(b.collected))),
      ...(b.error?.description && requested > 0 ? { error: String(b.error.description) } : {}),
    },
    bonusLines,
  };
}

/** v2/set-order calculationQuery for the site order (card / phone, promo code, bonuses to reserve, accrual «auto»). */
export type SetOrderQuery = ReturnType<typeof loyaltyCalculationQuery>;

export function setOrderQuery(
  lines: PromoLine[],
  q: { customer: LoyaltyCustomer; promocode?: string | null; applyBonuses: number }
): SetOrderQuery {
  return loyaltyCalculationQuery(lines, { client: clientRef(q.customer), promocode: q.promocode, applyBonuses: q.applyBonuses, collect: true });
}

export type SetOrderResult = {
  /** Bonuses MAXMA reserved (calculationResult.bonuses.applied) */
  applied: number;
  collected: number;
  anonymous: boolean;
  /** Bonus discount per query row (rows[i].discounts.bonuses), for re-splitting when MAXMA reserves another amount */
  bonusRows: number[];
};

/**
 * v2/set-order «site-<id>» with a ready calculationQuery (see setOrderQuery). A card / phone
 * MAXMA doesn't know → sent again anonymously (promo code only), unless bonuses are spent:
 * those can't be reserved anonymously, the not-found error is thrown.
 */
export async function setLoyaltyOrderQuery(orderId: number, query: SetOrderQuery): Promise<SetOrderResult> {
  const send = async (calculationQuery: SetOrderQuery) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data: any = await call("v2/set-order", { orderId: `site-${orderId}`, calculationQuery });
    const r = data?.calculationResult ?? {};
    const b = r.bonuses ?? {};
    const byId = new Map<string, number>();
    for (const row of Array.isArray(r.rows) ? r.rows : []) byId.set(String(row?.id), num(row?.discounts?.bonuses));
    return {
      applied: Math.floor(num(b.applied)),
      collected: Math.floor(num(b.collected)),
      bonusRows: (query.rows ?? []).map((row) => byId.get(row.id) ?? 0),
    };
  };
  const hasClient = Boolean(query.client);
  try {
    return { ...(await send(query)), anonymous: !hasClient };
  } catch (e) {
    if (e instanceof MaxmaError && e.notFound && hasClient) {
      if (bonusAmount(query.applyBonuses) > 0) throw e; // spent bonuses can't be reserved anonymously
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { client: _client, ...anonymous } = query;
      return { ...(await send({ ...anonymous, applyBonuses: 0, collectBonuses: 0 })), anonymous: true };
    }
    throw e;
  }
}

/**
 * Registers / updates the site order «site-<id>» in MAXMA with the card, promo code, the
 * spent bonuses (MAXMA reserves them) and accrual «auto». A card MAXMA doesn't know →
 * anonymous order (only the promo code). Returns MAXMA's applied / collected for checks.
 */
export async function setLoyaltyOrder(
  orderId: number,
  lines: PromoLine[],
  q: { customer: LoyaltyCustomer; promocode?: string | null; applyBonuses: number }
): Promise<SetOrderResult> {
  return setLoyaltyOrderQuery(orderId, setOrderQuery(lines, q));
}
