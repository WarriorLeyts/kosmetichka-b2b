import { normalizePriceType } from "./price-types.js";

const retailTypes = new Set(["Розница","Скидка","Опт","Крупный опт","Акция Розница","Акция Скидка","Акция Опт","Акция Крупный опт"]);
export function activeItem(r, known) {
  return r.ТипНоменклатуры === "Запас" && r.Недействителен === false &&
    r.ИсключитьИзПрайсЛистов === false && r.DeletionMark === false &&
    r.IsFolder === false && !!r.Description?.trim() && !!r.Code?.trim() &&
    !/^(?:[-–—. ]+$|тест(?:\s|$)|бонусная карта|0$)/i.test(r.Description.trim()) &&
    !!r.Ref_Key && !known.has(r.Ref_Key);
}

export function sellingPrices(rows, types) {
  const result = new Map();
  for (const r of rows) {
    const name = types.get(r.ВидЦен_Key);
    if (!retailTypes.has(name) || r.Актуальность !== true ||
        r.Характеристика_Key !== "00000000-0000-0000-0000-000000000000" ||
        !(Number(r.Цена) > 0) || !Number.isFinite(Number(r.Цена))) continue;
    result.set(normalizePriceType(name), Number(r.Цена));
  }
  return Array.from(result, ([priceType, price]) => ({priceType, price}));
}
