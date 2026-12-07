import { prisma } from "@/lib/prisma";
import { canonicalGroupName } from "@/scripts/onec-groups.js";
import { readGroupRegistry, syncManagerGroups } from "@/scripts/onec-manager-renames.js";

export type ManagerFolder = { key: string; ref: string | null; name: string; aliases: string[]; manager: boolean };
export type ManagerRegistry = { version: number; syncedAt: string | null; folders: ManagerFolder[] };

/** Pickers tolerate 1C downtime; destructive import cleanup does not. Registry is shared across processes. */
export async function managerGroupRegistry(refresh = false): Promise<ManagerRegistry> {
  if (refresh) {
    try { return await syncManagerGroups(prisma); }
    catch (error) { console.error("[1c-manager-groups] refresh failed:", error instanceof Error ? error.message : error); }
  }
  return readGroupRegistry(prisma);
}
export async function customerGroupNames(refresh = false): Promise<string[]> {
  return (await managerGroupRegistry(refresh)).folders.map(f => f.name);
}
export async function managerGroupNames(refresh = false): Promise<string[]> {
  return (await managerGroupRegistry(refresh)).folders.filter(f => f.manager).map(f => f.name);
}
export async function adminOnlyGroupNames(): Promise<string[]> {
  return (await managerGroupRegistry()).folders.filter(f => !f.manager).flatMap(f => [f.name, ...f.aliases]);
}
export async function resolveCustomerGroup(value: string) {
  const registry = await managerGroupRegistry(true);
  const name = canonicalGroupName(value, registry);
  return registry.folders.find(f => f.name === name) ?? null;
}
