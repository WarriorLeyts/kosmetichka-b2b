import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { productJson } from "@/lib/productResponse";
import { staffSeesOrder } from "@/lib/staffScope";
import { ADMIN_MANAGER, requireStaff } from "../../../_auth";
import { badId, notFound, parseId } from "../../../_shared";
const schema = z.object({ enabled: z.boolean() }).strict();
/** Personal permission only. The global Angiopharm exclusion is never changed. */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireStaff(ADMIN_MANAGER);
  if (!auth.ok) return auth.response;
  const orderId = parseId((await params).id);
  if (!orderId) return badId();
  if (!(await staffSeesOrder(auth.session, orderId))) return notFound();
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) return productJson({ error: "Укажите, открыть или закрыть доступ." }, { status: 400 });
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { customerId: true } });
  if (!order) return notFound();
  const changed = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${order.customerId} FOR UPDATE`;
    const customer = await tx.customer.findUnique({ where: { id: order.customerId }, select: { angiopharmAccess: true } });
    if (!customer) throw new Error("Клиент не найден");
    if (customer.angiopharmAccess === body.data.enabled) return false;
    await tx.customer.update({ where: { id: order.customerId }, data: { angiopharmAccess: body.data.enabled } });
    await tx.adminAuditLog.create({ data: {
      userId: auth.session.id, userName: auth.session.login, action: "customer.angiopharm-access", entity: "customer", entityId: String(order.customerId),
      summary: `${body.data.enabled ? "Открыт" : "Закрыт"} Ангиофарм через заказ №${orderId}`,
      before: { enabled: customer.angiopharmAccess }, after: { enabled: body.data.enabled, orderId },
    } });
    return true;
  });
  return productJson({ enabled: body.data.enabled, changed, customerId: order.customerId, collectionUrl: "/angiopharm" });
}
