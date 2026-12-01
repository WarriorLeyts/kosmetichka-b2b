import type { prisma } from "./prisma";
import type { Prisma } from "@prisma/client";
import { managerAcquisitionData } from "./dashboardMetrics";
/** Lock the profile so concurrent assignments cannot overwrite the first verified event. */
export async function saveCustomerManager(tx: Pick<typeof prisma, "customer" | "$queryRaw">, id: number, data: Prisma.CustomerUpdateInput, group: string, priceType: string) {
  await tx.$queryRaw`SELECT "id" FROM "Customer" WHERE "id" = ${id} FOR UPDATE`;
  const current = await tx.customer.findUnique({ where: { id } });
  if (!current) throw new Error("Клиент не найден");
  return tx.customer.update({ where: { id }, data: { ...data, ...managerAcquisitionData(current, group, priceType) } });
}
