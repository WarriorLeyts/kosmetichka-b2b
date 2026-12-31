import { odataAll, odataGet, odataPatch } from "./onec-odata.js";
import { isDeepStrictEqual } from "node:util";

// UNF stores the order source and the invoice property in different catalogues.
const property = "827ef4d3-541a-11f1-8190-10ffe0cbb38c";
const kind = "StandardODATA.Catalog_ЗначенияСвойствОбъектов";
const invoice = "Document_РасходнаяНакладная";
const order = "Document_ЗаказПокупателя";
const empty = "00000000-0000-0000-0000-000000000000";
export const sourceValues = new Map([
  ["5cf68dc6-0441-11f2-b242-10ffe0cbb38c", "2d1c0f0c-04e8-11f2-b242-10ffe0cbb38c"],
  ["5cf68db6-0441-11f2-b242-10ffe0cbb38c", "2d1c0f1c-04e8-11f2-b242-10ffe0cbb38c"],
]);

export function invoiceSourcePlan(doc, sources) {
  if (doc.DeletionMark || doc.ПоложениеЗаказаПокупателя !== "ВШапке") return null;
  const ref = doc.Заказ && doc.Заказ !== empty ? doc.Заказ : doc.ДокументОснование;
  const value = sourceValues.get(sources.get(ref));
  if (!value) return null;
  const rows = doc.ДополнительныеРеквизиты;
  if (!Array.isArray(rows)) throw Error("Нет таблицы дополнительных реквизитов");
  const existing = rows.filter(r => r.Свойство_Key === property);
  if (existing.length > 1 || (sources.has(doc.ДокументОснование) && doc.ДокументОснование !== ref)) return "conflict";
  const old = existing[0];
  if (old?.Значение && old.Значение !== empty)
    return old.Значение === value && old.Значение_Type === kind ? "same" : "conflict";
  if (old?.ТекстоваяСтрока) return "conflict";
  const row = { LineNumber: old?.LineNumber ?? String(rows.length + 1), Свойство_Key: property,
    Значение: value, Значение_Type: kind, ТекстоваяСтрока: "" };
  return old ? rows.map(r => r === old ? row : r) : [...rows, row];
}

function unrelated({ DataVersion, ДополнительныеРеквизиты, ...fields }) {
  return [fields, ДополнительныеРеквизиты.filter(r => r.Свойство_Key !== property)];
}

export async function syncInvoiceSources(since, apply = false) {
  const values = await odataGet("Catalog_ЗначенияСвойствОбъектов", {
    $filter: "Owner_Key eq guid'" + property + "' and DeletionMark eq false", $select: "Ref_Key,Description" });
  for (const id of sourceValues.values()) if (!values.some(v => v.Ref_Key === id)) throw Error("Нет значения источника 1С");
  const filter = [...sourceValues.keys()].map(k => "ИсточникПривлечения_Key eq guid'" + k + "'").join(" or ");
  const orders = await odataAll(order, { $filter: "DeletionMark eq false and (" + filter + ")", $select: "Ref_Key,ИсточникПривлечения_Key" });
  const sources = new Map(orders.map(o => [o.Ref_Key, o.ИсточникПривлечения_Key]));
  const docs = await odataAll(invoice, {
    $filter: "DeletionMark eq false and Date ge datetime'" + since + "T00:00:00'",
    $select: "Ref_Key,Заказ,ДокументОснование,ПоложениеЗаказаПокупателя,ДополнительныеРеквизиты,Posted" });
  const stats = { same: 0, conflict: 0, missing: 0, updated: 0, retail: 0, wholesale: 0, posted: 0 };
  for (const d of docs) {
    const plan = invoiceSourcePlan(d, sources);
    if (!plan) continue;
    if (typeof plan === "string") stats[plan]++;
    else if (!apply) stats.missing++;
    else {
      const read = async () => (await odataGet(invoice, { $filter: "Ref_Key eq guid'" + d.Ref_Key + "'" }))[0];
      const current = await read();
      const rows = invoiceSourcePlan(current, sources);
      if (!Array.isArray(rows)) continue;
      await odataPatch(invoice, d.Ref_Key, { ДополнительныеРеквизиты: rows });
      const saved = await read();
      if (invoiceSourcePlan(saved, sources) !== "same" || !isDeepStrictEqual(unrelated(current), unrelated(saved)))
        throw Error("Проверить накладную " + current.Number);
      stats.updated++;
    }
    const source = sources.get(d.Заказ) ?? sources.get(d.ДокументОснование);
    if (source === [...sourceValues.keys()][0]) stats.retail++;
    else stats.wholesale++;
    if (d.Posted) stats.posted++;
  }
  return stats;
}
