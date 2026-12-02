import { prisma } from "@/lib/prisma";
import { CATEGORY_C_SETTINGS_KEY, CATEGORY_C_VALUES_KEY, loadCategoryCSettings } from "../scripts/category-c-settings.js";
export { CATEGORY_C_SETTINGS_KEY };
export async function categoryCOptions(db = prisma) {
  const [dictionary, counts] = await Promise.all([
    db.cmsSetting.findUnique({ where: { key: CATEGORY_C_VALUES_KEY } }),
    db.product.groupBy({ by: ["categoryCMegaRef", "categoryCMega"], where: { categoryCMegaRef: { not: null } }, _count: { _all: true } }),
  ]);
  const options = new Map<string, { ref: string; label: string; count: number }>();
  if (Array.isArray(dictionary?.value)) for (const raw of dictionary.value) {
    const row = raw as { ref?: unknown; label?: unknown };
    if (typeof row?.ref === "string" && typeof row.label === "string") options.set(row.ref, { ref: row.ref, label: row.label, count: 0 });
  }
  for (const row of counts) if (row.categoryCMegaRef && row.categoryCMega) {
    const known = options.get(row.categoryCMegaRef);
    options.set(row.categoryCMegaRef, { ref: row.categoryCMegaRef, label: known?.label ?? row.categoryCMega, count: (known?.count ?? 0) + row._count._all });
  }
  return [...options.values()].sort((a, b) => a.label.localeCompare(b.label, "ru"));
}
export async function categoryCPresentation() {
  const settings = await loadCategoryCSettings(prisma);
  const dictionary = await prisma.cmsSetting?.findUnique({ where: { key: CATEGORY_C_VALUES_KEY } });
  const values = Array.isArray(dictionary?.value) ? dictionary.value as { ref: string; label: string }[] : [];
  return { ...settings, selectedLabels: settings.valueRefs.map(ref => values.find(o => o.ref === ref)?.label ?? (ref === "482d6a4c-ee25-11f1-b236-10ffe0cbb38c" ? "Декабрь" : "Значение из 1С")) };
}
