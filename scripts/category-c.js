/** Additional property of MEGA only; other stores' Category C fields never grant this exception. */
export const CATEGORY_C_MEGA_PROPERTY = '0b38ddcf-42d2-11f1-816c-10ffe0cbb38c';
export const CATEGORY_C_MEGA_DECEMBER = '482d6a4c-ee25-11f1-b236-10ffe0cbb38c';
const EMPTY = '00000000-0000-0000-0000-000000000000';
const array = value => !value ? [] : Array.isArray(value) ? value : [value];

export function categoryCMegaValues(classifier) {
  const property = array(classifier?.Свойства?.Свойство).find(p => p.Ид === CATEGORY_C_MEGA_PROPERTY);
  return new Map(array(property?.ВариантыЗначений?.Справочник).map(v => [String(v.ИдЗначения), String(v.Значение || '').trim()]));
}

export function categoryCMegaFields(ref, values = new Map()) {
  const key = String(ref ?? '').trim().toLowerCase();
  if (!key || key === EMPTY) return { categoryCMega: null, categoryCMegaRef: null };
  return { categoryCMega: values.get(key) || (key === CATEGORY_C_MEGA_DECEMBER ? 'Декабрь' : null), categoryCMegaRef: key };
}

/** An omitted property in a delta is not a removal; an explicit empty value is. */
export function categoryCMegaImport(product, classifier, full = false) {
  const property = array(product?.ЗначенияСвойств?.ЗначенияСвойства).find(p => p.Ид === CATEGORY_C_MEGA_PROPERTY);
  if (!property && !(full && array(classifier?.Свойства?.Свойство).some(p => p.Ид === CATEGORY_C_MEGA_PROPERTY))) return {};
  return categoryCMegaFields(property?.Значение, categoryCMegaValues(classifier));
}

/** Full, successfully fetched OData table only. Compare-and-set protects concurrent exchanges. */
export async function syncCategoryCMega(db, rows, values) {
  const wanted = new Map();
  for (const row of rows) {
    if (row.Свойство_Key !== CATEGORY_C_MEGA_PROPERTY || !row.Ref_Key) throw new Error('Неверные строки категории С МЕГА');
    if (wanted.has(row.Ref_Key)) throw new Error('Повторная категория С МЕГА у номенклатуры');
    wanted.set(row.Ref_Key, categoryCMegaFields(row.Значение, values));
  }
  const products = await db.product.findMany({ select: { id: true, guid: true, categoryCMega: true, categoryCMegaRef: true } });
  let changed = 0, skipped = 0;
  for (const p of products) {
    const data = wanted.get(p.guid) ?? categoryCMegaFields(null);
    if (data.categoryCMega === p.categoryCMega && data.categoryCMegaRef === p.categoryCMegaRef) continue;
    const result = await db.product.updateMany({ where: { id: p.id, categoryCMega: p.categoryCMega, categoryCMegaRef: p.categoryCMegaRef }, data });
    changed += result.count; skipped += 1 - result.count;
  }
  return { checked: products.length, source: rows.length, changed, skipped };
}
