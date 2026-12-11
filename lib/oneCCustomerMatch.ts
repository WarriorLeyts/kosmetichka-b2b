import { prisma } from "@/lib/prisma";

/** A verified phone may belong to several counterparties. Never choose the first one. */
export async function uniqueOneCCustomer(phone: string, db: Pick<typeof prisma, "oneCCustomer"> = prisma) {
  const rows = await db.oneCCustomer.findMany({ where: { OR: [{ phone }, { phones: { has: phone } }] }, take: 2 });
  return rows.length === 1 ? rows[0] : null;
}
