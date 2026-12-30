import { perfumeBundleExportPrices } from "./perfume-bundle-export.js";
import { aggregateAssortmentLines } from "./assortment-lines.js";
import { phonesFromCounterparty } from "./onec-phones.js";
// Site order → «Заказ покупателя» in 1С over OData (instead of 1С fetching orders by the standard exchange).
// Same document the 1С integration made: number «СА-000209», unposted, the service fields copied from the
// latest site order in 1С (СА-…). No database client here: lib/onecOrders.ts claims, retries and acks.
import { odataAll, odataCreate, odataGet, odataPatch } from "./onec-odata.js";
import { cmlComment } from "./onec-order-comment.js";

export const EMPTY = "00000000-0000-0000-0000-000000000000";
// Catalog_СтавкиНДС: «Без НДС» is a real reference, distinct from zero percent and an empty GUID.
const NO_VAT = "0bf9235d-e0a9-11f0-ae3b-8cefff82df07";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENTITY = "Document_ЗаказПокупателя";
const PRODUCT_TYPE = "StandardODATA.Catalog_Номенклатура";
const UNIT_TYPE = "StandardODATA.Catalog_КлассификаторЕдиницИзмерения";

/** Header fields copied from the template (the latest «СА-» order: same organisation, state, store, VAT…). */
export const HEADER_COPY = [
  "ВалютаДокумента_Key", "ВидЗаказа", "ВидЗаказа_Type", "ХозяйственнаяОперация_Key", "УсловияСчетаЗаказа_Key",
  "СпециальныйНалоговыйРежим", "Кратность", "Курс", "Организация_Key", "ПоложениеСклада", "ПоложениеДатыОтгрузки",
  "ПоложениеДокументаПоступления", "ПоложениеВидаРабот", "УчетПотребностиПоСкладам", "УчетПотребностиПоЗаказам",
  "УчитыватьВНУ", "БанковскийСчет_Key", "НДСВключатьВСтоимость", "НалогообложениеНДС", "СостояниеЗаказа",
  "СостояниеЗаказа_Type", "СуммаВключаетНДС", "СтруктурнаяЕдиницаРезерв_Key", "СтруктурнаяЕдиницаПродажи_Key",
  "ТипДенежныхСредств", "СпособДоставки",
];

// Child records of «Сайт Косметичка» in the UNF customer acquisition directory.
// Both parts of a split order must keep the original buyer segment, even when
// the order qualified only for card prices or the customer changed segment.
export function siteOrderSource(order, env = process.env) {
  const type = order.priceType || order.customer?.priceType;
  return ["wholesale", "big_wholesale", "franchise"].includes(type)
    ? env.ONEC_SITE_WHOLESALE_SOURCE || "5cf68db6-0441-11f2-b242-10ffe0cbb38c"
    : env.ONEC_SITE_RETAIL_SOURCE || "5cf68dc6-0441-11f2-b242-10ffe0cbb38c";
}

export const isGuid = (v) => GUID.test(String(v || "")) && v !== EMPTY;
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

/** «СА-000209» — the number the 1С integration gave site order 209. */
export function orderNumber(id) {
  return "СА-" + String(id).padStart(6, "0");
}

/** «СК-000209» — the second document of a wholesale order: its part from «0. Склад» (lib/orderWarehouses.ts). */
export function stockOrderNumber(id) {
  return "СК-" + String(id).padStart(6, "0");
}

/** Moscow wall-clock time as 1С wants it: 2026-11-08T15:14:11 */
export function moscowLocal(d) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(d))
      .map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * The document body. Pure: everything 1С-side is passed in.
 * order: { id, createdAt, comment (already with promo / bonuses), items: [{ guid, quantity, price, total, discount, bonusDiscount }] }
 * ctx: { template, counterpartyRef, contractRef, units: Map(guid → unit ref), customerName, phone,
 *        number? (default СА-…), warehouse? (1С structural unit for the reserve; default — the template's),
 *        commentPrefix? (the common «Покупатель с сайта»: who the customer is), at? (document date; default — now) }
 */
export function buildOrderBody(order, ctx) {
  const tpl = ctx.template || {};
  const body = {};
  for (const k of HEADER_COPY) if (tpl[k] !== undefined && tpl[k] !== null && tpl[k] !== "") body[k] = tpl[k];
  body.ВидОперации = "ЗаказНаПродажу";
  body.ИсточникПривлечения_Key = ctx.sourceRef || siteOrderSource(order);
  body.Number = ctx.number || orderNumber(order.id);
  if (ctx.warehouse) body.СтруктурнаяЕдиницаРезерв_Key = ctx.warehouse;
  // the moment it goes to 1С, not when the customer ordered (owner, 2026-11-10: the 1С list goes by upload time)
  body.Date = moscowLocal(ctx.at ?? Date.now());
  body.Контрагент_Key = ctx.counterpartyRef;
  body.Договор_Key = ctx.contractRef;
  body.Комментарий = [ctx.commentPrefix, order.comment].filter(Boolean).join(" | ");
  const name = String(ctx.customerName || "").trim();
  body.КонтактноеЛицо = name;
  body.ИнформацияПоКонтрагенту = [
    ["Наименование", name],
    ["Полное наименование", name],
    ["Юр./Физ. лицо", "Физ. лицо"],
    ["Телефон", ctx.phone || ""],
  ].map(([Вид, Представление], i) => ({ LineNumber: String(i + 1), Вид, Представление }));

  const tplLine = (tpl.Запасы || [])[0] || {};
  const vat = body.НалогообложениеНДС === "НеОблагаетсяНДС" && (!tplLine.СтавкаНДС_Key || tplLine.СтавкаНДС_Key === EMPTY)
    ? NO_VAT : tplLine.СтавкаНДС_Key;
  const store = body.СтруктурнаяЕдиницаРезерв_Key;
  body.Запасы = aggregateAssortmentLines(perfumeBundleExportPrices(order.items)).map((it, i) => {
    const total = Number(it.total) || 0;
    const disc = Math.min(Math.max(0, Number(it.discount) || 0) + Math.max(0, Number(it.bonusDiscount) || 0), Math.max(0, total));
    const sum = round2(total - disc);
    const row = {
      LineNumber: String(i + 1),
      Номенклатура: it.guid,
      Номенклатура_Type: PRODUCT_TYPE,
      ТипНоменклатурыЗапас: true,
      Количество: Number(it.quantity) || 0,
      Цена: Number(it.price) || 0,
      ПроцентСкидкиНаценки: total > 0 && disc > 0 ? round2((disc / total) * 100) : 0,
      СуммаСкидкиНаценки: disc,
      Сумма: sum,
      СуммаНДС: 0,
      Всего: sum,
    };
    const unit = ctx.units?.get(it.guid) || tplLine.ЕдиницаИзмерения;
    if (unit) {
      row.ЕдиницаИзмерения = unit;
      row.ЕдиницаИзмерения_Type = UNIT_TYPE;
    }
    if (vat) row.СтавкаНДС_Key = vat;
    if (store) row.СтруктурнаяЕдиницаРезерв_Key = store;
    return row;
  });
  body.СуммаДокумента = round2(body.Запасы.reduce((s, r) => s + r.Всего, 0));
  return body;
}

let tplCache = null;
/** The latest site order in 1С («СА-…», last 60 days) — its service fields are what a site order needs. */
export async function orderTemplate(env = process.env) {
  if (tplCache && Date.now() - tplCache.at < 3600_000) return tplCache.doc;
  const since = moscowLocal(Date.now() - 60 * 86400_000);
  const heads = await odataGet(ENTITY, { $select: "Ref_Key,Number,Date,DeletionMark", $filter: `Date gt datetime'${since}'` }, env);
  const site = heads.filter((h) => !h.DeletionMark && String(h.Number || "").startsWith("СА-"));
  if (!site.length) throw new Error("В 1С нет заказов с сайта (СА-…) за 60 дней — не из чего взять настройки документа");
  const latest = site.reduce((a, b) => (b.Date > a.Date ? b : a));
  const doc = (await odataGet(`${ENTITY}(guid'${latest.Ref_Key}')`, {}, env)) ?? null;
  const one = Array.isArray(doc) ? doc[0] : doc;
  tplCache = { at: Date.now(), doc: one };
  return one;
}

/**
 * The order's document already in 1С (made before — by us or by the old exchange): by its number «СА-000209»,
 * or — in case 1С numbered it its own way — by the counterparty and the exact date-time of the order.
 */
export async function findOrderDoc(number, createdAt, counterpartyRef = null, env = process.env) {
  const year = moscowLocal(createdAt).slice(0, 4);
  const rows = await odataGet(ENTITY, { $select: "Ref_Key,Number,Posted,DeletionMark,Контрагент_Key,ИсточникПривлечения_Key", $filter: `Number eq ${q(number)} and Date ge datetime'${year}-01-01T00:00:00'` }, env);
  const byNumber = rows.find((r) => !r.DeletionMark && String(r.Number).trim() === number);
  if (byNumber || !isGuid(counterpartyRef)) return byNumber ?? null;
  const same = await odataGet(ENTITY, { $select: "Ref_Key,Number,Posted,DeletionMark,Контрагент_Key,ИсточникПривлечения_Key", $filter: `Контрагент_Key eq guid'${counterpartyRef}' and Date eq datetime'${moscowLocal(createdAt)}'` }, env);
  return same.find((r) => !r.DeletionMark) ?? null;
}

/** The order as prepareOrder wants it (db — a Prisma client).
 * @returns {Promise<{id:number,priceType:string|null,createdAt:Date,comment:string,customer:import("@prisma/client").Customer,items:Array<import("@prisma/client").OrderItem & {guid?:string}>}|null>}
 */
export async function loadOrder(db, id) {
  const o = await db.order.findUnique({ where: { id }, include: { customer: true, items: { orderBy: { id: "asc" } } } });
  if (!o) return null;
  const guids = new Map((await db.product.findMany({ where: { id: { in: o.items.map((i) => i.productId) } }, select: { id: true, guid: true } })).map((p) => [p.id, p.guid]));
  return { id: o.id, priceType: o.priceType, createdAt: o.createdAt, comment: cmlComment(o), customer: o.customer, items: perfumeBundleExportPrices(o.items.map((i) => ({ ...i, guid: guids.get(i.productId) }))) };
}

const digits = (s) => String(s || "").replace(/\D/g, "");

/** A linked card points directly to its owner in 1С, even if the account has another phone. */
export async function findCardCounterparty(card, env = process.env) {
  const number = String(card || "").trim();
  if (!number) return null;
  const rows = await odataGet("Catalog_ДисконтныеКарты", { $select: "ВладелецКарты_Key,DeletionMark", $filter: `КодКартыШтрихкод eq ${q(number)}` }, env);
  const owners = [...new Set(rows.filter((r) => !r.DeletionMark && isGuid(r.ВладелецКарты_Key)).map((r) => r.ВладелецКарты_Key))];
  if (!owners.length) return null;
  const found = await odataGet("Catalog_Контрагенты", { $select: "Ref_Key,DeletionMark,IsFolder", $filter: owners.map((id) => `Ref_Key eq guid'${id}'`).join(" or ") }, env);
  const refs = [...new Set(found.filter((r) => !r.DeletionMark && !r.IsFolder && isGuid(r.Ref_Key)).map((r) => r.Ref_Key))];
  return refs.length === 1 ? refs[0] : null;
}

/** A Russian subscriber number without country/trunk prefix. No suffix-only matching. */
export function counterpartyPhone(phone) {
  let d = digits(phone);
  if (d.length === 11 && (d.startsWith("7") || d.startsWith("8"))) d = d.slice(1);
  return d.length === 10 ? d : "";
}
let phoneMemo = null;
let phoneLoading = null;
export function clearCounterpartyPhoneCache() { phoneMemo = null; phoneLoading = null; }
/** Full normalised comparison handles +7, 8, ten digits, spaces, parentheses and dashes in 1С too. */
export async function phoneCounterpartyRefs(phone, env = process.env, { buyersOnly = false } = {}) {
  const number = counterpartyPhone(phone);
  if (!number) return [];
  const key = `${env.ODATA_BASE_URL || ""}:${env.ODATA_USER || ""}`;
  let memo = phoneMemo;
  if (!memo || memo.key !== key || Date.now() - memo.at >= 60_000) {
    if (!phoneLoading || phoneLoading.key !== key) {
      const promise = odataAll("Catalog_Контрагенты", { $filter: "DeletionMark eq false and IsFolder eq false", $select: "Ref_Key,DeletionMark,IsFolder,Покупатель,Description,НаименованиеПолное,НомерТелефонаДляПоиска,КонтактнаяИнформация" }, 5000, env).then((rows) => {
        const byPhone = new Map();
        const buyersByPhone = new Map();
        for (const row of rows) {
          if (row.DeletionMark || row.IsFolder || !isGuid(row.Ref_Key)) continue;
          for (const n of phonesFromCounterparty(row)) {
            const key = counterpartyPhone(n);
            const refs = byPhone.get(key) || new Set(); refs.add(row.Ref_Key); byPhone.set(key, refs);
            if (row.Покупатель === true) {
              const buyers = buyersByPhone.get(key) || new Set(); buyers.add(row.Ref_Key); buyersByPhone.set(key, buyers);
            }
          }
        }
        const result = { key, at: Date.now(), byPhone, buyersByPhone }; phoneMemo = result; return result;
      });
      phoneLoading = { key, promise };
      promise.finally(() => { if (phoneLoading?.promise === promise) phoneLoading = null; }).catch(() => {});
    }
    memo = await phoneLoading.promise;
  }
  const refs = (buyersOnly ? memo.buyersByPhone : memo.byPhone).get(number);
  return refs ? [...refs] : [];
}

export async function findPhoneCounterparty(phone, env = process.env) {
  // A supplier may have the same contact phone; only buyers are automatic order destinations.
  const refs = await phoneCounterpartyRefs(phone, env, { buyersOnly: true });
  return refs.length === 1 ? refs[0] : null;
}

/** Counterparty: explicit 1С id, linked card's owner, then a unique phone match. */
export async function findCounterparty(oneCId, phone, env = process.env, loyaltyCard = "") {
  if (isGuid(oneCId)) {
    const r = await odataGet("Catalog_Контрагенты", { $select: "Ref_Key,DeletionMark,IsFolder", $filter: `Ref_Key eq guid'${oneCId}'` }, env);
    if (r[0] && !r[0].DeletionMark && !r[0].IsFolder) return r[0].Ref_Key;
  }
  const cardOwner = await findCardCounterparty(loyaltyCard, env);
  if (cardOwner) return cardOwner;
  return findPhoneCounterparty(phone, env);
}

/** Standard management-ledger settlement accounts; filled values are preserved. */
export const COUNTERPARTY_ACCOUNTS = {
  СчетУчетаРасчетовСПокупателем_Key: "62.01",
  СчетУчетаАвансовПокупателя_Key: "62.02",
  СчетУчетаРасчетовСПоставщиком_Key: "60.01",
  СчетУчетаАвансовПоставщику_Key: "60.02",
};
const ACCOUNT_FIELDS = Object.keys(COUNTERPARTY_ACCOUNTS);
const ACCOUNT_LABELS = {
  СчетУчетаРасчетовСПокупателем_Key: "расчёты с покупателем",
  СчетУчетаАвансовПокупателя_Key: "авансы покупателя",
  СчетУчетаРасчетовСПоставщиком_Key: "расчёты с поставщиком",
  СчетУчетаАвансовПоставщику_Key: "авансы поставщику",
};

/** Resolve all defaults before writing anything. Do not retain stale/deleted ledger refs in a cache. */
export async function defaultCounterpartyAccounts(env = process.env) {
  const rows = await odataGet("ChartOfAccounts_Управленческий", { $select: "Ref_Key,Code,DeletionMark" }, env);
  const result = {};
  for (const [field, code] of Object.entries(COUNTERPARTY_ACCOUNTS)) {
    const matches = rows.filter(r => !r.DeletionMark && String(r.Code).trim() === code && isGuid(r.Ref_Key));
    if (matches.length !== 1) throw new Error(`В плане счетов 1С не найден единственный действующий счёт ${code} (${ACCOUNT_LABELS[field]}).`);
    result[field] = matches[0].Ref_Key;
  }
  return result;
}

async function readCounterpartyAccounts(ref, env) {
  if (!isGuid(ref)) throw new Error("Некорректный код контрагента 1С для проверки счетов учёта.");
  const row = (await odataGet("Catalog_Контрагенты", { $select: "Ref_Key,DeletionMark,IsFolder," + ACCOUNT_FIELDS.join(","), $filter: `Ref_Key eq guid'${ref}'` }, env))[0];
  if (!row || row.DeletionMark || row.IsFolder) throw new Error("Не найден действующий контрагент 1С для проверки счетов учёта.");
  return row;
}

/** Fill only empty fields and require read-back confirmation before a document may be sent. */
export async function ensureCounterpartyAccounts(ref, env = process.env) {
  const cur = await readCounterpartyAccounts(ref, env);
  const invalid = ACCOUNT_FIELDS.filter(f => cur[f] && cur[f] !== EMPTY && !isGuid(cur[f]));
  if (invalid.length) throw new Error(`Некорректные счета учёта контрагента 1С: ${invalid.map(f => ACCOUNT_LABELS[f]).join(", ")}.`);
  const empty = ACCOUNT_FIELDS.filter(f => !isGuid(cur[f]));
  if (!empty.length) return [];
  const defaults = await defaultCounterpartyAccounts(env);
  const patch = Object.fromEntries(empty.map(f => [f, defaults[f]]));
  await odataPatch("Catalog_Контрагенты", ref, patch, env);
  const saved = await readCounterpartyAccounts(ref, env);
  const missing = ACCOUNT_FIELDS.filter(f => !isGuid(saved[f]) || (patch[f] && saved[f].toLowerCase() !== patch[f].toLowerCase()));
  if (missing.length) throw new Error(`1С не подтвердила заполнение счетов учёта: ${missing.map(f => ACCOUNT_LABELS[f]).join(", ")}.`);
  return empty;
}

/**
 * One counterparty in 1С for site customers that 1С hasn't got and who have no loyalty card (owner,
 * 2026-11-10): no counterparty is made per customer — the order goes to «Покупатель с сайта», the
 * customer's name and phone go to the document (contact person, comment).
 */
export const SITE_BUYER_NAME = "Покупатель с сайта";

export async function findSiteBuyer(env = process.env) {
  const name = env.ONEC_SITE_BUYER || SITE_BUYER_NAME;
  const rows = (await odataGet("Catalog_Контрагенты", { $select: "Ref_Key,DeletionMark,IsFolder", $filter: `Description eq ${q(name)}` }, env)).filter((r) => !r.DeletionMark && !r.IsFolder);
  return rows[0]?.Ref_Key ?? null;
}

/**
 * Contract: the one of the counterparty's latest «Заказ покупателя» / «Расходная накладная» (what the 1С integration
 * did — checked on all site orders since September); without history — «С покупателем» of the template's
 * organisation, «Основной договор» and valid ones first.
 */
export async function findContract(counterpartyRef, orgRef, before = null, env = process.env) {
  const rows = await odataGet(
    "Catalog_ДоговорыКонтрагентов",
    { $select: "Ref_Key,Description,ВидДоговора,Организация_Key,Недействителен,DeletionMark", $filter: `Owner eq cast(guid'${counterpartyRef}', 'Catalog_Контрагенты')` },
    env
  );
  const buyer = rows.filter((c) => c.ВидДоговора === "СПокупателем" && !c.DeletionMark && (!orgRef || c.Организация_Key === orgRef));
  const usable = new Set(buyer.map((c) => c.Ref_Key));
  const history = [];
  for (const entity of ["Document_ЗаказПокупателя", "Document_РасходнаяНакладная"]) {
    history.push(...(await odataGet(entity, { $select: "Date,Договор_Key,DeletionMark", $filter: `Контрагент_Key eq guid'${counterpartyRef}'` }, env)));
  }
  const used = history.filter((d) => !d.DeletionMark && usable.has(d.Договор_Key) && (!before || d.Date < before)).sort((a, b) => (a.Date < b.Date ? 1 : -1))[0];
  if (used) return used.Договор_Key;
  const score = (c) => (c.Недействителен ? 0 : 2) + (String(c.Description || "").trim().toLowerCase() === "основной договор" ? 1 : 0);
  buyer.sort((a, b) => score(b) - score(a));
  return buyer[0]?.Ref_Key ?? null;
}

export const PRICE_KIND_NAMES = { franchise: "Франшиза", retail: "Розница", discount: "Скидка", wholesale: "Опт", big_wholesale: "Крупный опт" };

/**
 * «Основной договор» «С покупателем» of the template's organisation for a counterparty that has none
 * (e.g. its only contract is with another organisation) — what the 1С integration did. Kind of prices by
 * the customer's price type on the site.
 */
export async function createContract(ref, priceType, tpl, env = process.env) {
  const kinds = await odataGet("Catalog_ВидыЦен", { $select: "Ref_Key,Description,DeletionMark" }, env);
  const want = PRICE_KIND_NAMES[priceType] || "Розница";
  const kind = kinds.find((k) => !k.DeletionMark && String(k.Description || "").trim() === want);
  const body = { Description: "Основной договор", Owner: ref, Owner_Type: "StandardODATA.Catalog_Контрагенты", ВидДоговора: "СПокупателем", Организация_Key: tpl.Организация_Key };
  if (isGuid(tpl.ВалютаДокумента_Key)) body.ВалютаРасчетов_Key = tpl.ВалютаДокумента_Key;
  if (kind) body.ВидЦен_Key = kind.Ref_Key;
  return odataCreate("Catalog_ДоговорыКонтрагентов", body, env);
}

/** guid → base unit of the products (Catalog_Номенклатура.ЕдиницаИзмерения_Key). */
export async function productUnits(guids, env = process.env) {
  const out = new Map();
  const list = [...new Set(guids.filter(isGuid))];
  for (let i = 0; i < list.length; i += 20) {
    const part = list.slice(i, i + 20);
    const rows = await odataGet("Catalog_Номенклатура", { $select: "Ref_Key,ЕдиницаИзмерения_Key", $filter: part.map((g) => `Ref_Key eq guid'${g}'`).join(" or ") }, env);
    for (const r of rows) if (isGuid(r.ЕдиницаИзмерения_Key)) out.set(r.Ref_Key, r.ЕдиницаИзмерения_Key);
  }
  return out;
}

/**
 * Everything 1С-side for an order → { body, problems }. problems (Russian, for the admin) — the order can't go yet.
 * order: { id, createdAt, comment, customer: { oneCId, phone, name, companyName }, items: [{ guid, productName, … }] }
 */
export async function prepareOrder(order, env = process.env, { createMissingContract = false, fillAccounts = false } = {}) {
  const problems = [];
  const template = await orderTemplate(env);
  const c = order.customer || {};
  const wholesale = ["wholesale", "big_wholesale", "franchise"].includes(c.priceType);
  // Order routing: card owner → profile phone → shared site buyer (owner decision, 2026-11-14).
  let counterpartyRef = await findCounterparty(wholesale ? c.oneCId : null, c.phone, env, wholesale ? "" : c.loyaltyCard);
  // A missing/ambiguous personal match never blocks the shared buyer, even when a card is linked.
  let siteBuyer = false;
  if (!counterpartyRef && !wholesale) {
    counterpartyRef = await findSiteBuyer(env);
    siteBuyer = Boolean(counterpartyRef);
  }
  if (!counterpartyRef) {
    const ambiguousBuyers = wholesale && (await phoneCounterpartyRefs(c.phone, env, { buyersOnly: true })).length > 1;
    problems.push(ambiguousBuyers
      ? `В 1С несколько покупателей с телефоном клиента «${c.companyName || c.name || c.phone}». Выберите нужного контрагента в карточке клиента и укажите его код 1С.`
      : wholesale
        ? `Оптовый покупатель «${c.companyName || c.name || c.phone}» не найден в 1С. ${c.manager ? `Менеджер «${c.manager}» назначен, но привязка к контрагенту отсутствует или недействительна. Проверьте код 1С и телефоны клиента.` : "Назначьте ему менеджера 1С и личного контрагента."}`
        : `Покупатель «${c.companyName || c.name || c.phone}» не найден по карте и телефону, и в 1С нет контрагента «${env.ONEC_SITE_BUYER || SITE_BUYER_NAME}»`);
  }
  let contractRef = counterpartyRef ? await findContract(counterpartyRef, template.Организация_Key, moscowLocal(order.createdAt), env) : null;
  // no contract with our organisation (e.g. only with another one) — make «Основной договор», as the integration did
  if (counterpartyRef && !contractRef && createMissingContract) contractRef = (await createContract(counterpartyRef, c.priceType, template, env)).Ref_Key;
  if (counterpartyRef && !contractRef) problems.push("У покупателя в 1С нет договора «С покупателем» нашей организации");
  // empty settlement accounts → the «Расходная накладная» would not post; fill them now (only when really sending)
  if (counterpartyRef && fillAccounts) {
    const filled = await ensureCounterpartyAccounts(counterpartyRef, env).catch((e) => {
      problems.push(`Счета учёта контрагента 1С не проверены: ${e instanceof Error ? e.message : e}`);
      return [];
    });
    if (filled.length) console.log(`[1c-orders] заказ ${order.id}: контрагенту проставлены счета учёта (${filled.length})`);
  }
  for (const it of order.items) if (!isGuid(it.guid)) problems.push(`Товар «${it.productName}» без кода 1С`);
  if (!order.items.length) problems.push("В заказе нет товаров");
  const units = await productUnits(order.items.map((i) => i.guid), env);
  const ctx = { template, sourceRef: siteOrderSource(order, env), counterpartyRef, contractRef, units, customerName: c.companyName || c.name, phone: c.phone };
  // the common buyer: who it really is — first thing in the comment (both documents of a wholesale order)
  if (siteBuyer) ctx.commentPrefix = `Клиент: ${[c.companyName || c.name, c.phone].filter(Boolean).join(", ")}`;
  const body = buildOrderBody(order, ctx);
  // ctx: to build more documents of the same order (wholesale: the part from the warehouse)
  return { body, problems, counterpartyRef, ctx, siteBuyer };
}

/** Creates the document (unposted). */
export async function createOrderDoc(body, env = process.env) {
  await ensureCounterpartyAccounts(body.Контрагент_Key, env);
  return odataCreate(ENTITY, body, env);
}

// A retry may link a document created before this change. Preserve manual attribution.
export async function fillLinkedSiteSource(doc, order, env = process.env) {
  if (!isGuid(doc.Ref_Key) || doc.DeletionMark || doc.ИсточникПривлечения_Key !== EMPTY) return;
  await odataPatch(ENTITY, doc.Ref_Key, { ИсточникПривлечения_Key: siteOrderSource(order, env) }, env);
}
