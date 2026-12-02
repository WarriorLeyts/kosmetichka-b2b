import { CATEGORY_C_MEGA_DECEMBER } from './category-c.js';
export const CATEGORY_C_SETTINGS_KEY = 'category-c-mega-settings';
export const CATEGORY_C_VALUES_KEY = 'category-c-mega-values';
export const CATEGORY_C_DEFAULTS = { visible: true, valueRefs: [CATEGORY_C_MEGA_DECEMBER], sellEntireStock: true };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function readCategoryCSettings(raw) {
  if (raw == null) return { ...CATEGORY_C_DEFAULTS, valueRefs: [...CATEGORY_C_DEFAULTS.valueRefs] };
  if (typeof raw !== 'object' || typeof raw.visible !== 'boolean' || typeof raw.sellEntireStock !== 'boolean' || !Array.isArray(raw.valueRefs) || raw.valueRefs.some(r => typeof r !== 'string' || !GUID.test(r))) throw new Error('Invalid Category C settings');
  return { visible: raw.visible, sellEntireStock: raw.sellEntireStock, valueRefs: [...new Set(raw.valueRefs.map(r => r.toLowerCase()))] };
}
export async function loadCategoryCSettings(db) {
  // Minimal fake clients used by stock-policy unit tests do not model CmsSetting.
  const row = db.cmsSetting ? await db.cmsSetting.findUnique({ where: { key: CATEGORY_C_SETTINGS_KEY } }) : null;
  return readCategoryCSettings(row?.value);
}
export async function persistCategoryCValues(db, values) {
  if (!values.size) return; // A delta without the classifier must not erase the dictionary.
  const value = [...values].map(([ref, label]) => ({ ref, label }));
  const old = await db.cmsSetting.findUnique({ where: { key: CATEGORY_C_VALUES_KEY } });
  if (JSON.stringify(old?.value) === JSON.stringify(value)) return;
  await db.cmsSetting.upsert({ where: { key: CATEGORY_C_VALUES_KEY }, update: { value, updatedBy: '1С' }, create: { key: CATEGORY_C_VALUES_KEY, value, updatedBy: '1С' } });
}
