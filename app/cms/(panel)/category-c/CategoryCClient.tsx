"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { cmsApi, fmtDate } from "@/lib/cms/client";
import { Badge, Btn, Card, PageHeader, Toggle } from "@/components/cms/ui";
type Settings = { visible: boolean; valueRefs: string[]; sellEntireStock: boolean };
type Data = { settings: Settings; options: { ref: string; label: string; count: number; unavailable?: boolean }[]; revision: string | null; updatedBy: string | null };
export function CategoryCClient() {
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function load() {
    try { const next = await cmsApi<Data>("/api/cms/settings/category-c"); setData(next); setForm(next.settings); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : "Не удалось загрузить настройки"); }
  }
  useEffect(() => {
    let alive = true;
    cmsApi<Data>("/api/cms/settings/category-c").then(next => { if (alive) { setData(next); setForm(next.settings); } }).catch(e => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, []);
  async function save() {
    if (!data || !form || busy) return;
    setBusy(true); setError("");
    try {
      await cmsApi("/api/cms/settings/category-c", { method: "PUT", body: { settings: form, revision: data.revision } });
      await load(); toast.success("Сохранено. Доступный остаток пересчитан.");
    } catch (e) { const message = e instanceof Error ? e.message : "Ошибка сохранения"; setError(message); toast.error(message); }
    finally { setBusy(false); }
  }
  const dirty = data && form && JSON.stringify(form) !== JSON.stringify(data.settings);
  const selected = data?.options.filter(o => form?.valueRefs.includes(o.ref)) ?? [];
  return <div className="max-w-3xl">
    <PageHeader title="Категория С" subtitle="Источник: поле «Категория С МЕГА» в 1С. Настройки действуют на сайте и в приложениях." />
    {error ? <div role="alert" className="mb-4 rounded-lg bg-red-50 p-4 text-sm text-red-700">{error}<Btn variant="ghost" onClick={load}>Обновить настройки</Btn></div> : null}
    {!data || !form ? <p className="text-sm text-neutral-500">{error ? "" : "Загрузка…"}</p> : <>
      <Card className="mb-4 space-y-4 p-5">
        <div><h2 className="mb-1 font-semibold">Какие товары выводить</h2><p className="text-sm text-neutral-500">Выберите одно или несколько значений из 1С. При следующем месяце достаточно изменить выбор здесь.</p></div>
        <div className="grid gap-2 sm:grid-cols-2">
          {data.options.map(option => <label key={option.ref} className="flex cursor-pointer items-center gap-3 rounded-lg bg-neutral-50 p-3">
            <input type="checkbox" disabled={busy || (option.unavailable && !form.valueRefs.includes(option.ref))} checked={form.valueRefs.includes(option.ref)} onChange={e => setForm({ ...form, valueRefs: e.target.checked ? [...form.valueRefs, option.ref] : form.valueRefs.filter(ref => ref !== option.ref) })} className="size-4 accent-[#8E1B47]" />
            <span className="flex-1 text-sm font-medium">{option.label}</span>{option.unavailable ? <Badge tone="amber">Нет в 1С — снимите отметку</Badge> : <Badge>{option.count} товаров</Badge>}
          </label>)}
        </div>
        {!data.options.length ? <p className="text-sm text-amber-700">Значения ещё не получены. Выполните обмен номенклатурой с 1С.</p> : null}
        <p className="text-xs text-neutral-500">Новые значения появятся после обмена с 1С. Сами отметки у товаров меняются в 1С.</p>
      </Card>
      <Card className="mb-4 space-y-5 p-5">
        <div><Toggle disabled={busy} label="Показывать раздел на главной Team" checked={form.visible} onChange={visible => setForm({ ...form, visible })} /><p className="ml-11 mt-1 text-sm text-neutral-500">Админ и менеджеры увидят кнопку «Категория С» с выбранными товарами.</p></div>
        <div><Toggle disabled={busy} label="Продавать весь остаток выбранных товаров" checked={form.sellEntireStock} onChange={sellEntireStock => setForm({ ...form, sellEntireStock })} /><p className="ml-11 mt-1 text-sm text-neutral-500">Можно продавать последние штуки из магазина. Если выключить — вернутся обычные правила остатка. Этот переключатель действует независимо от показа раздела.</p></div>
      </Card>
      <Card className="mb-4 p-5">
        <div className="font-medium">После сохранения</div>
        <p className="mt-1 text-sm text-neutral-600">{selected.map(o => o.label).join(", ") || "Значения не выбраны"} · {selected.reduce((sum, o) => sum + o.count, 0)} товаров</p>
        <p className="mt-1 text-sm text-neutral-500">Доступный остаток будет пересчитан сразу. Следующие обмены с 1С сохранят ваш выбор. Скрытые товары и товары без фото продолжат подчиняться своим правилам показа.</p>
      </Card>
      <div className="flex flex-wrap items-center gap-3"><Btn onClick={save} loading={busy} disabled={!dirty || ((form.visible || form.sellEntireStock) && !form.valueRefs.length)}>Сохранить настройки</Btn><Btn variant="outline" onClick={() => setForm(data.settings)} disabled={busy || !dirty}>Отменить изменения</Btn>{data.revision ? <span className="text-xs text-neutral-500">{fmtDate(data.revision)} · {data.updatedBy}</span> : null}</div>
    </>}
  </div>;
}
