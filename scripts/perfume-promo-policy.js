import { campaignFromSettings, preserveCampaignPrices } from './campaign-policy.js';
import { normalizePriceType } from './price-types.js';
import { PROMO_SELECTION_KEY, readPromoPriceSelection } from './promo-price-import.js';

export const PERFUME_PROMO_SOURCE_KEY = 'promo:shared-perfume-retail';
export const PERFUME_ROOT = '72237d6a-dd48-4555-9713-9251841da837';
export const ORIGINAL_PERFUME_ROOTS = ['620c6b61-4a10-11f1-a231-d45d64282814','c21e4e66-4b91-11f1-817b-10ffe0cbb38c','620c6b6a-4a10-11f1-a231-d45d64282814'];
const ZERO = '00000000-0000-0000-0000-000000000000';
function descendants(categories, roots) {
  const out = new Set(roots);
  for (let i = 0; i < categories.length; i++) {
    let added = false;
    for (const c of categories) if (out.has(c.parentGuid) && !out.has(c.guid)) { out.add(c.guid); added = true; }
    if (!added) break;
  }
  return out;
}
export const originalPerfumeGroups = categories => descendants(categories, ORIGINAL_PERFUME_ROOTS);
function eligibleProduct(product, perfume, originals) {
  // Either category can exclude an original; 1C remains authoritative for eligibility.
  return !originals.has(product.categoryGuid) && !originals.has(product.categoryGuid1C)
    && perfume.has(product.categoryGuid1C || product.categoryGuid);
}

/** Only posted installations matching the frozen, dated 1C snapshot may enable this rule. */
export function buildPerfumePromoSource({ documents, kinds, selection, categories, products }) {
  if (!readPromoPriceSelection(selection)) throw new Error('Нет проверенной выборки акционных цен');
  const rows = new Map(selection.rows.filter(r => r.priceType === 'promo_retail').map(r => [r.productGuid, r]));
  const perfume = descendants(categories, [PERFUME_ROOT]);
  const originals = originalPerfumeGroups(categories);
  const eligible = new Set(products.filter(p => eligibleProduct(p, perfume, originals)).map(p => p.guid));
  const retailKinds = new Set(kinds.filter(k => normalizePriceType(k.Description) === 'promo_retail').map(k => k.Ref_Key));
  const guids = new Set();
  const evidence = [];
  for (const doc of documents) {
    const day = String(doc.Date || '').slice(0, 10);
    if (doc.Posted !== true || doc.DeletionMark !== false || day < selection.from || day > selection.through) continue;
    let count = 0;
    for (const line of doc.Запасы || []) {
      const guid = line.Номенклатура_Key;
      const selected = rows.get(guid);
      if (!eligible.has(guid) || !selected || !retailKinds.has(line.ВидЦены_Key) || line.Характеристика_Key !== ZERO
        || selected.period !== doc.Date || Number(line.Цена) !== selected.price || !(selected.price > 0)) continue;
      guids.add(guid); count++;
    }
    if (count) evidence.push({ ref: doc.Ref_Key, number: doc.Number, date: doc.Date, count });
  }
  if (!guids.size || !evidence.length) throw new Error('Не найдено подтверждённых акционных цен парфюма');
  return { version: 1, from: selection.from, through: selection.through, productGuids: [...guids].sort(), documents: evidence };
}
export function readPerfumePromoSource(raw) {
  if (raw == null) return null;
  if (raw.version !== 1 || !Array.isArray(raw.productGuids) || !Array.isArray(raw.documents) || !raw.documents.length
    || !/^\d{4}-\d{2}-\d{2}$/.test(raw.from) || !/^\d{4}-\d{2}-\d{2}$/.test(raw.through)
    || raw.from > raw.through || raw.productGuids.some(g => typeof g !== 'string' || !g)) throw new Error('Неверный источник общей акционной цены парфюма');
  return new Set(raw.productGuids);
}
/** Run inside the same import lock as prices/classification. Does not rewrite any 1C tariff. */
export async function refreshPerfumePromoFlags(db) {
  const raw = (await db.cmsSetting.findUnique({ where: { key: PERFUME_PROMO_SOURCE_KEY } }))?.value;
  const source = readPerfumePromoSource(raw);
  if (!source) return { checked: 0, enabled: 0, disabled: 0 };
  const selection = (await db.cmsSetting.findUnique({ where: { key: PROMO_SELECTION_KEY } }))?.value;
  const matching = selection && selection.from === raw.from && selection.through === raw.through;
  const [categories, products] = await Promise.all([
    db.category.findMany({ select: { guid: true, parentGuid: true } }),
    db.product.findMany({ where: { guid: { in: matching ? [...source] : [] } }, select: { guid: true, categoryGuid: true, categoryGuid1C: true } }),
  ]);
  const originals = originalPerfumeGroups(categories), perfume = descendants(categories, [PERFUME_ROOT]);
  const eligible = products.filter(p => eligibleProduct(p, perfume, originals)).map(p => p.guid);
  // A product created after the campaign snapshot can be absent from every
  // incremental XML offer. Repair missing rows before enabling the shared rate.
  if (eligible.length) {
    const promo = await db.cmsSetting.findUnique({ where: { key: 'promo' } });
    if (preserveCampaignPrices(campaignFromSettings(promo?.value))) {
      const expected = readPromoPriceSelection(selection);
      const present = await db.productPrice.findMany({
        where: { productGuid: { in: eligible }, priceType: 'promo_retail' },
        select: { productGuid: true },
      });
      const seen = new Set(present.map(p => p.productGuid));
      const data = eligible.flatMap(productGuid => {
        const price = expected?.get(productGuid)?.get('promo_retail');
        return price && !seen.has(productGuid) ? [{ productGuid, priceType: 'promo_retail', price }] : [];
      });
      if (data.length) await db.productPrice.createMany({ data, skipDuplicates: true });
    }
  }
  const enabled = await db.product.updateMany({ where: { guid: { in: eligible }, universalPromoRetail: false }, data: { universalPromoRetail: true } });
  const disabled = await db.product.updateMany({ where: { guid: { notIn: eligible }, universalPromoRetail: true }, data: { universalPromoRetail: false } });
  return { checked: products.length, enabled: enabled.count, disabled: disabled.count };
}
