import { GROUP_RENAMES, GROUP_REGISTRY_KEY, GROUP_REFRESH_MS, defaultGroupRegistry, parseGroupRegistry, reconcileGroupRegistry } from "./onec-groups.js";
import { odataAll, odataConfigured } from "./onec-odata.js";

/** Only labels change. IDs, credentials, customer acquisition history and 1C objects are untouched. */
export async function applyGroupRenames(tx, pairs) {
  const changes = [];
  for (const [oldName, newName] of pairs) {
    if (oldName === newName) continue;
    const names = await tx.user.updateMany({ where: { role: "manager", oneCGroup: { in: [oldName, newName] }, name: oldName }, data: { name: newName } });
    const staff = await tx.user.updateMany({ where: { oneCGroup: oldName }, data: { oneCGroup: newName } });
    const customers = await tx.customer.updateMany({ where: { manager: oldName }, data: { manager: newName } });
    const cached = await tx.oneCCustomer.updateMany({ where: { manager: oldName }, data: { manager: newName } });
    if (names.count || staff.count || customers.count || cached.count) changes.push({ oldName, newName, names: names.count, staff: staff.count, customers: customers.count, cached: cached.count });
  }
  return changes;
}

export async function readGroupRegistry(prisma) {
  const row = await prisma.cmsSetting.findUnique({ where: { key: GROUP_REGISTRY_KEY } });
  return parseGroupRegistry(row?.value);
}

export async function renameStoredManagerGroups(prisma) {
  const registry = await readGroupRegistry(prisma);
  const pairs = registry.folders.flatMap(f => f.aliases.map(old => [old, f.name]));
  return prisma.$transaction(tx => applyGroupRenames(tx, pairs.length ? pairs : GROUP_RENAMES));
}

const pending = new WeakMap();
/** Refresh during every customer import and when a staff picker opens; coalesce simultaneous reads. */
export async function syncManagerGroups(prisma, env = process.env, force = false) {
  if (pending.has(prisma)) return pending.get(prisma);
  const work = (async () => {
    const initial = await readGroupRegistry(prisma);
    if (!odataConfigured(env) || (!force && Date.now() - Date.parse(initial.syncedAt || "") < GROUP_REFRESH_MS)) return initial;
    const startedAt = new Date().toISOString();
    const rows = await odataAll("Catalog_Контрагенты", { $select: "Ref_Key,Description,DeletionMark,IsFolder", $filter: "IsFolder eq true" }, 5000, env);
    return prisma.$transaction(async tx => {
      await tx.cmsSetting.upsert({ where: { key: GROUP_REGISTRY_KEY }, create: { key: GROUP_REGISTRY_KEY, value: defaultGroupRegistry() }, update: {} });
      // A second process/import must read the latest aliases after the first transaction commits.
      await tx.$queryRaw`SELECT "key" FROM "CmsSetting" WHERE "key" = ${GROUP_REGISTRY_KEY} FOR UPDATE`;
      const current = await readGroupRegistry(tx);
      if (current.syncedAt && current.syncedAt > startedAt) return current;
      const next = reconcileGroupRegistry(current, rows);
      next.syncedAt = startedAt;
      await applyGroupRenames(tx, next.folders.flatMap(f => f.aliases.map(old => [old, f.name])));
      await tx.cmsSetting.update({ where: { key: GROUP_REGISTRY_KEY }, data: { value: next } });
      return next;
    }, { timeout: 30_000 });
  })();
  pending.set(prisma, work);
  try { return await work; } finally { pending.delete(prisma); }
}
