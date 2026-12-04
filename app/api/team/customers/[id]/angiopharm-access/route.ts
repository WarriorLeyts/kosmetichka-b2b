import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { productJson } from "@/lib/productResponse";
import { staffSeesCustomer } from "@/lib/staffScope";
import { ADMIN_MANAGER, requireStaff } from "../../../_auth";
import { badId, notFound, parseId } from "../../../_shared";
const schema = z.object({ enabled: z.boolean() }).strict();
/** Personal permission only. The global Angiopharm exclusion is never changed. */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireStaff(ADMIN_MANAGER);
  if (!auth.ok) return auth.response;
  const customerId = parseId((await params).id);
  if (!customerId) return badId();
  if (!(await staffSeesCustomer(auth.session, customerId))) return notFound();
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) return productJson({ error: "Укажите, открыть или закрыть доступ." }, { status: 400 });
  const changed = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${customerId} FOR UPDATE`;
    const customer = await tx.customer.findUnique({ where: { id: customerId }, select: { angiopharmAccess: true } });
    if (!customer) return null;
    if (customer.angiopharmAccess === body.data.enabled) return false;
    await tx.customer.update({ where: { id: customerId }, data: { angiopharmAccess: body.data.enabled } });
    await tx.adminAuditLog.create({ data: {
      userId: auth.session.id, userName: auth.session.login, action: "customer.angiopharm-access", entity: "customer", entityId: String(customerId),
      summary: `${body.data.enabled ? "Открыт" : "Закрыт"} Ангиофарм в карточке клиента`,
      before: { enabled: customer.angiopharmAccess }, after: { enabled: body.data.enabled, source: "customer-card" },
    } });
    return true;
  });
  if (changed === null) return notFound();
  return productJson({ enabled: body.data.enabled, changed, customerId, collectionUrl: "/angiopharm" });
}
