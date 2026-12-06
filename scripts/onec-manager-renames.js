import { GROUP_RENAMES } from "./onec-groups.js";

/** Rename site labels together without unlinking customers, moving 1C counterparties, or
 * recording a new manager acquisition. Safe to repeat before every customer import. */
export async function renameStoredManagerGroups(prisma) {
  return prisma.$transaction(async (tx) => {
    const changes = [];
    for (const [oldName, newName] of GROUP_RENAMES) {
      const names = await tx.user.updateMany({
        where: { role: "manager", oneCGroup: oldName, name: oldName }, data: { name: newName },
      });
      const staff = await tx.user.updateMany({ where: { oneCGroup: oldName }, data: { oneCGroup: newName } });
      const customers = await tx.customer.updateMany({ where: { manager: oldName }, data: { manager: newName } });
      const cached = await tx.oneCCustomer.updateMany({ where: { manager: oldName }, data: { manager: newName } });
      if (names.count || staff.count || customers.count || cached.count) {
        changes.push({ oldName, newName, names: names.count, staff: staff.count, customers: customers.count, cached: cached.count });
      }
    }
    return changes;
  });
}
