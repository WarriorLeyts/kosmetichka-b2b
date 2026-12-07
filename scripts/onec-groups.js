/** @typedef {{key:string,ref:string|null,name:string,manager:boolean,aliases:string[]}} ManagerFolder
 * @typedef {{version:number,syncedAt:string|null,folders:ManagerFolder[]}} ManagerRegistry */
/** Fixed folder identities, not a discovery-based allowlist. Renaming one never grants a new group. */
export const GROUP_DEFINITIONS = [
  { key: "insana", ref: "f9645981-5f8f-11ef-a0b5-f4b5203bf9a5", name: "Ахтаева Инсана", manager: true, aliases: [] },
  { key: "rayana", ref: "48ed83b3-1ce0-11ef-9395-0008caad2348", name: "Бимарзаева Раяна", manager: true, aliases: [] },
  { key: "tamila", ref: "396ef4fb-5e1c-11ef-a0b2-f4b5203bf9a5", name: "Бажаева Тамила", manager: true, aliases: ["Даудова Радима"] },
  { key: "milana", ref: "8edfba62-e77f-11ef-a0e5-1c1b0d0c63d1", name: "Лорсанова Милана", manager: true, aliases: [] },
  { key: "petka", ref: "c303353a-fe47-11ef-a10b-f4b5203bf9a5", name: "Петька Сагаипова", manager: true, aliases: [] },
  { key: "saida", ref: "046aa150-29a6-11f0-a131-1c1b0d0c63d1", name: "Сайханова Милихан", manager: true, aliases: ["Сулейманова Сайде"] },
  { key: "unassigned-rayana", ref: null, name: "Раяна", manager: false, aliases: [] },
  { key: "sales", ref: "48ed83b0-1ce0-11ef-9395-0008caad2348", name: "Отдел Продаж", manager: false, aliases: [] },
];
export const IMPORT_GROUPS = GROUP_DEFINITIONS.map(f => f.name);
export const GROUP_RENAMES = GROUP_DEFINITIONS.flatMap(f => f.aliases.map(old => [old, f.name]));
export const GROUP_REGISTRY_KEY = "onec:manager-folders";
export const GROUP_REFRESH_MS = 60_000;

/** @returns {ManagerRegistry} */
export function defaultGroupRegistry() {
  return { version: 1, syncedAt: null, folders: GROUP_DEFINITIONS.map(f => ({ ...f, aliases: [...f.aliases] })) };
}

/** Validate persisted identities before using their labels for permissions/import cleanup. */
/** @returns {ManagerRegistry} */
export function parseGroupRegistry(value) {
  if (value == null) return defaultGroupRegistry();
  if (value.version !== 1 || !Array.isArray(value.folders) || value.folders.length !== GROUP_DEFINITIONS.length) throw new Error("Некорректный реестр папок менеджеров 1С");
  const folders = GROUP_DEFINITIONS.map(seed => {
    const found = value.folders.filter(f => f.key === seed.key);
    if (found.length !== 1) throw new Error("Повтор или отсутствие ID папки менеджера");
    const f = found[0];
    if ((seed.ref && f.ref !== seed.ref) || (f.ref && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(f.ref)) || typeof f.name !== "string" || !f.name.trim() || !Array.isArray(f.aliases) || f.aliases.some(a => typeof a !== "string" || !a.trim())) throw new Error("Повреждена привязка папки менеджера 1С");
    return { ...seed, ref: f.ref || null, name: f.name.trim(), aliases: [...new Set([...seed.aliases, ...f.aliases])] };
  });
  const owners = new Map(), refs = new Set();
  for (const f of folders) {
    if (f.ref && refs.has(f.ref)) throw new Error("Одна папка 1С назначена разным группам");
    if (f.ref) refs.add(f.ref);
    for (const name of [f.name, ...f.aliases]) {
      if (name === "Розничные клиенты" || (owners.has(name) && owners.get(name) !== f.key)) throw new Error("Конфликт названий папок менеджеров 1С");
      owners.set(name, f.key);
    }
  }
  return { version: 1, syncedAt: value.syncedAt || null, folders };
}

/** @param {unknown} value @param {ManagerRegistry} registry */
export function canonicalGroupName(value, registry = defaultGroupRegistry()) {
  const name = String(value || "").trim();
  return registry.folders.find(f => f.name === name || f.aliases.includes(name))?.name || name;
}

/** A missing/replaced/deleted folder must stop cleanup, never erase customers' links. */
export function reconcileGroupRegistry(previous, rows) {
  const old = parseGroupRegistry(previous);
  const folders = old.folders.map(f => {
    const matches = rows.filter(r => f.ref ? String(r.Ref_Key).toLowerCase() === f.ref.toLowerCase() : !r.DeletionMark && r.IsFolder !== false && String(r.Description || "").trim() === f.name);
    if (!matches.length && !f.ref && !f.manager) return f; // legacy optional administrator folder
    if (matches.length !== 1 || matches[0].DeletionMark || matches[0].IsFolder === false || !String(matches[0].Description || "").trim()) throw new Error(`Не найдена или неоднозначна папка менеджера 1С «${f.name}»; очистка привязок остановлена`);
    const row = matches[0], name = String(row.Description).trim();
    return { ...f, ref: String(row.Ref_Key).toLowerCase(), name, aliases: [...new Set([...f.aliases, f.name].filter(a => a !== name))] };
  });
  return parseGroupRegistry({ version: 1, syncedAt: old.syncedAt, folders });
}
