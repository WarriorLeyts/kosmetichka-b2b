import { createHash } from "node:crypto";
import { odataAll } from "./onec-odata.js";
import { normalizePriceType } from "./price-types.js";
import { PROMO_PRICE_TYPES, selectDatedPromoPrices } from "./promo-price-import.js";
import { buildPerfumePromoSource } from "./perfume-promo-policy.js";

export class SourceError extends Error {}

export async function prepareSource(db, settings, read = odataAll) {
  const { from, through, sharedPerfume } = settings.priceSource ?? {};
  const valid = day => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0,10) === day;
  if (!valid(from) || !valid(through) || from > through)
    throw new SourceError("Выберите первый и последний день загрузки цен из 1С.");
  const until = new Date(Date.parse(through) + 86400000).toISOString().slice(0,10);
  let kinds, documents;
  const register = [];
  try {
    kinds = await read("Catalog_ВидыЦен", { $filter: "DeletionMark eq false", $select: "Ref_Key,Description" });
    documents = await read("Document_УстановкаЦенНоменклатуры", {
      $filter: `Posted eq true and DeletionMark eq false and Date ge datetime'${from}T00:00:00' and Date lt datetime'${until}T00:00:00'`,
      $select: "Ref_Key,Number,Date,Posted,DeletionMark,Запасы",
    }, 25);
    for (const kind of kinds.filter(k => PROMO_PRICE_TYPES.includes(normalizePriceType(k.Description)))) {
      register.push(...await read("InformationRegister_ЦеныНоменклатуры", {
        $filter: `Period ge datetime'${from}T00:00:00' and Period lt datetime'${until}T00:00:00' and ВидЦен_Key eq guid'${kind.Ref_Key}'`,
        $select: "Period,Номенклатура_Key,Характеристика_Key,ВидЦен_Key,Цена,Актуальность,ДокументУстановки",
        $orderby: "Period,Номенклатура_Key,Характеристика_Key",
      }));
    }
  } catch {
    throw new SourceError("Не удалось загрузить цены из 1С. Повторите проверку.");
  }
  const posted = new Map(documents.filter(d => d.Posted === true && d.DeletionMark === false)
    .map(d => [d.Ref_Key, d.Date]));
  const rows = register.filter(row => row.Актуальность === true && row.Period &&
    posted.get(row.ДокументУстановки) === row.Period);
  let selection;
  try {
    selection = selectDatedPromoPrices(rows, kinds, {from, through});
  } catch {
    throw new SourceError("Проверьте совпадающие по времени установки цен в 1С.");
  }
  const guids = [...new Set(selection.rows.map(r => r.productGuid))];
  if (!guids.length) throw new SourceError("За выбранный период нет акционных цен в проведённых документах 1С.");
  const products = await db.product.findMany({ where: { guid: { in: guids } },
    select: { guid: true, categoryGuid: true, categoryGuid1C: true } });
  if (!products.length) throw new SourceError("В каталоге нет товаров из выбранных документов 1С.");
  let perfume = null;
  if (sharedPerfume) {
    const categories = await db.category.findMany({select:{guid:true,parentGuid:true}});
    try {
      perfume = buildPerfumePromoSource({documents, kinds, selection, categories, products});
    } catch {
      throw new SourceError("Не найдены подтверждённые акционные цены для парфюма. Проверьте период или отключите единую цену.");
    }
  }
  const known = new Set(products.map(p => p.guid));
  const prices = selection.rows.filter(r => known.has(r.productGuid));
  const version = createHash("sha256").update(JSON.stringify([settings.name, settings.startsAt, settings.endsAt,
    from, through, selection.rows, [...known].sort(), perfume?.productGuids])).digest("hex");
  return { selection, prices, perfume, version, count: known.size, pending: guids.length - known.size };
}
