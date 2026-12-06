/**
 * Только эти группы 1С («Родитель») попадают на сайт — выгрузка, которую сделали 08.11.2026
 * (6 менеджеров + «Раяна» и «Отдел Продаж»). Контрагенты других групп пропускаются. Их же можно выбрать
 * клиенту в заказе (lib/onecCustomers.ts). Новая группа → добавить сюда (и менеджера — в MANAGER_GROUPS
 * в lib/staffScope.ts).
 */
export const IMPORT_GROUPS = [
  "Ахтаева Инсана",
  "Бимарзаева Раяна",
  "Бажаева Тамила",
  "Лорсанова Милана",
  "Петька Сагаипова",
  "Сулейманова Сайде",
  "Раяна",
  "Отдел Продаж",
];

// A renamed folder remains the same manager/customer assignment. Accept the old spelling from
// already open screens and legacy customers.xml, but only offer/store the current 1C name.
export const GROUP_RENAMES = [["Даудова Радима", "Бажаева Тамила"]];

export function canonicalGroupName(value) {
  const name = String(value || "").trim();
  return GROUP_RENAMES.find(([old]) => old === name)?.[1] || name;
}
