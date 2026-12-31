import { it, expect } from "vitest";
import { invoiceSourcePlan, sourceValues } from "../scripts/invoice-source.js";

const doc = { Заказ: "order", ПоложениеЗаказаПокупателя: "ВШапке", ДополнительныеРеквизиты: [] };
const sources = new Map([["order", [...sourceValues.keys()][0]], ["other", [...sourceValues.keys()][1]]]);
it.each([...sourceValues])("sets the invoice property for %s and leaves other fields alone", (source, value) => {
  const unrelated = Object.freeze({ Свойство_Key: "cashier", Значение: "keep", LineNumber: "1" });
  const map = new Map([["order",source]]);
  const rows = invoiceSourcePlan({...doc, ДополнительныеРеквизиты:[unrelated]},map);
  expect(rows).toEqual([unrelated,expect.objectContaining({Значение:value,LineNumber:"2"})]);
  if (!Array.isArray(rows)) throw Error("missing rows");
  expect(invoiceSourcePlan({...doc,ДополнительныеРеквизиты: rows},map)).toBe("same");
  expect(invoiceSourcePlan({...doc,ДополнительныеРеквизиты: [ {...rows[1], Значение:"manual"} ]},map)).toBe("conflict");
});
it("requires a unique site order and ignores deleted documents",()=>{
  expect(invoiceSourcePlan({...doc,Заказ:"other-store"},sources)).toBeNull();
  expect(invoiceSourcePlan({...doc,DeletionMark:true},sources)).toBeNull();
  expect(invoiceSourcePlan({...doc,ДокументОснование:"other"},sources)).toBe("conflict");
  expect(invoiceSourcePlan({...doc,Заказ:null,ДокументОснование:"order"},sources)).toHaveLength(1);
});
