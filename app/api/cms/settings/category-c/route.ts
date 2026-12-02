import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { productJson } from "@/lib/productResponse";
import { categoryCOptions, CATEGORY_C_SETTINGS_KEY } from "@/lib/categoryCSettings";
import { readCategoryCSettings } from "@/scripts/category-c-settings.js";
import { withPriceImportLock } from "@/scripts/price-import-lock.js";
import { refreshWholesaleStock } from "@/scripts/wholesale-stock-policy.js";
import { cmsGuard, isGuardError } from "@/lib/cms/auth";

export async function GET(request: Request) {
  const auth = await cmsGuard(request, "settings.edit");
  if (isGuardError(auth)) return auth;
  const [options, row] = await Promise.all([categoryCOptions(), prisma.cmsSetting.findUnique({ where: { key: CATEGORY_C_SETTINGS_KEY } })]);
  const settings = readCategoryCSettings(row?.value);
  const selectable = [...options, ...settings.valueRefs.filter(ref => !options.some(o => o.ref === ref)).map(ref => ({ ref, label: "Ранее выбранное значение", count: 0, unavailable: true }))];
  return productJson({ settings, options: selectable, revision: row?.updatedAt.toISOString() ?? null, updatedBy: row?.updatedBy ?? null });
}
const schema = z.object({ settings: z.object({ visible: z.boolean(), valueRefs: z.array(z.string().uuid()).max(100), sellEntireStock: z.boolean() }).strict(), revision: z.string().datetime().nullable() }).strict();
export async function PUT(request: Request) {
  const auth = await cmsGuard(request, "settings.edit");
  if (isGuardError(auth)) return auth;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return productJson({ error: "Проверьте выбранные значения и настройки." }, { status: 400 });
  const settings = { ...parsed.data.settings, valueRefs: [...new Set(parsed.data.settings.valueRefs.map(r => r.toLowerCase()))] };
  if ((settings.visible || settings.sellEntireStock) && !settings.valueRefs.length) return productJson({ error: "Выберите хотя бы одно значение категории С." }, { status: 400 });
  try {
    const result = await withPriceImportLock(() => prisma.$transaction(async tx => {
      const before = await tx.cmsSetting.findUnique({ where: { key: CATEGORY_C_SETTINGS_KEY } });
      if ((before?.updatedAt.toISOString() ?? null) !== parsed.data.revision) throw Object.assign(new Error("Настройки уже изменились. Обновите страницу и повторите сохранение."), { code: "CATEGORY_C_CONFLICT" });
      const options = await categoryCOptions(tx as typeof prisma);
      if (settings.valueRefs.some(ref => !options.some(o => o.ref === ref))) throw Object.assign(new Error("Выбранное значение ещё не получено из 1С. Обновите список после обмена."), { code: "CATEGORY_C_UNKNOWN" });
      const who = auth.user.name || auth.user.login;
      await tx.cmsSetting.upsert({ where: { key: CATEGORY_C_SETTINGS_KEY }, create: { key: CATEGORY_C_SETTINGS_KEY, value: settings, updatedBy: who }, update: { value: settings, updatedBy: who } });
      let refreshed = await refreshWholesaleStock(tx, { settings });
      for (let i = 0; refreshed.skipped && i < 2; i++) refreshed = await refreshWholesaleStock(tx, { settings });
      if (refreshed.skipped) throw Object.assign(new Error("Остатки меняются в 1С. Повторите сохранение."), { code: "CATEGORY_C_CONFLICT" });
      await tx.adminAuditLog.create({ data: { userId: auth.user.id, userName: who, ip: auth.ip, action: "settings.category-c", entity: "setting", entityId: CATEGORY_C_SETTINGS_KEY, summary: `Категория С МЕГА: ${options.filter(o => settings.valueRefs.includes(o.ref)).map(o => o.label).join(", ") || "не выбрано"}`, before: before?.value ?? Prisma.JsonNull, after: settings } });
      return refreshed;
    }, { timeout: 120_000 }), process.env, { wait: false });
    return productJson({ ok: true, refreshed: result });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (["CATEGORY_C_CONFLICT", "CATEGORY_C_UNKNOWN", "PRICE_IMPORT_BUSY"].includes(code ?? "")) return productJson({ error: (error as Error).message }, { status: code === "CATEGORY_C_UNKNOWN" ? 400 : 409 });
    throw error;
  }
}
