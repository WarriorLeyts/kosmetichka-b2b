import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { PERFUME_BUNDLE_PRODUCTS } from "@/lib/perfumeBundle";
import { customerStock } from "@/lib/utils";
import { orderSums } from "@/lib/orderPricing";
import { diffLines, changeChatMessage } from "@/lib/orderChanges";
import { isMaxmaOrder, recalcOrderLoyalty } from "@/lib/maxmaOrders";
import { notifyLater } from "@/lib/notify";
import { lockedByOrderId } from "@/lib/orderLock";
import { staffSeesOrder } from "@/lib/staffScope";
import { ADMIN_MANAGER, requireStaff } from "../../../_auth";
import { badId, notFound, parseId } from "../../../_shared";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({ group: z.string().min(1).max(60), productIds: z.array(z.number().int().positive()).length(3) }).strict();
class SwapError extends Error { constructor(message: string, public status = 400) { super(message); } }
async function load(orderId: number, group: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { items: { orderBy: { id: "asc" } }, customer: { select: { priceType: true } } } });
  if (!order) throw new SwapError("Заказ не найден", 404);
  if (order.status !== "assembly" || order.oneCExportedAt || order.oneCSendingAt || order.oneCRef || order.oneCStockRef) throw new SwapError("Ароматы можно заменить только во время сборки, до передачи заказа в 1С.", 409);
  const rows = order.items.filter(i => i.giftBundleId === group).sort((a, b) => Number(b.giftRole === "paid") - Number(a.giftRole === "paid") || a.id - b.id);
  if (rows.length !== 3 || rows.filter(i => i.giftRole === "paid" && i.price === 999).length !== 1 || rows.filter(i => i.giftRole === "gift" && i.price === 0).length !== 2 || rows.some(i => i.quantity !== rows[0].quantity)) throw new SwapError("Набор изменился. Обновите заказ.", 409);
  const products = await prisma.product.findMany({ where: { guid: { in: PERFUME_BUNDLE_PRODUCTS.map(p => p.guid) } }, include: { images: { take: 1, orderBy: { id: "asc" } } } });
  return { order, rows, products, packs: rows[0].quantity };
}
export async function GET(request: Request, context: Context) {
  const auth = await requireStaff(ADMIN_MANAGER); if (!auth.ok) return auth.response;
  const id = parseId((await context.params).id); if (!id) return badId();
  if (!await staffSeesOrder(auth.session, id)) return notFound();
  const group = new URL(request.url).searchParams.get("group");
  if (!group || group.length > 60) return NextResponse.json({ error: "Выберите набор" }, { status: 400 });
  try {
    const { order, rows, products, packs } = await load(id, group);
    return NextResponse.json({ group, packs, productIds: rows.map(i => i.productId), products: PERFUME_BUNDLE_PRODUCTS.flatMap(offer => { const p = products.find(p => p.guid === offer.guid); if (!p) return []; const other = order.items.filter(i => i.giftBundleId !== group && i.productId === p.id).reduce((sum, i) => sum + i.quantity, 0); const available = customerStock(p.stock, order.priceType ?? order.customer.priceType, p.wholesaleStock); return [{ id: p.id, name: p.name, imagePath: p.images[0]?.path ?? null, available: available == null ? null : Math.max(0, available - other) }]; }) });
  } catch (e) { if (e instanceof SwapError) return NextResponse.json({ error: e.message }, { status: e.status }); throw e; }
}
async function replace(request: Request, context: Context) {
  const auth = await requireStaff(ADMIN_MANAGER); if (!auth.ok) return auth.response;
  const id = parseId((await context.params).id); if (!id) return badId();
  if (!await staffSeesOrder(auth.session, id)) return notFound();
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Выберите ровно три аромата" }, { status: 400 });
  try {
    const { order, rows, products, packs } = await load(id, body.data.group);
    const selected = body.data.productIds.map(id => products.find(p => p.id === id));
    if (selected.some(p => !p || p.assortmentEnabled)) throw new SwapError("Можно выбрать только четыре акционных аромата по 30 мл.");
    if ([...body.data.productIds].sort().join() === rows.map(i => i.productId).sort().join()) return NextResponse.json({ success: true, changed: false });
    const wanted = new Map<number, number>();
    for (const p of selected) wanted.set(p!.id, (wanted.get(p!.id) ?? 0) + packs);
    for (const p of selected) {
      const other = order.items.filter(i => i.giftBundleId !== body.data.group && i.productId === p!.id).reduce((sum, i) => sum + i.quantity, 0);
      const available = customerStock(p!.stock, order.priceType ?? order.customer.priceType, p!.wholesaleStock);
      if (available != null && other + wanted.get(p!.id)! > available) throw new SwapError(`«${p!.name}»: не хватает для выбранного количества наборов.`);
    }
    await prisma.$transaction(async tx => {
      const claim = await tx.order.updateMany({ where: { id, status: "assembly", updatedAt: order.updatedAt, oneCExportedAt: null, oneCSendingAt: null, oneCRef: null, oneCStockRef: null }, data: { customerConfirmed: false } });
      if (!claim.count) throw new SwapError("Заказ изменился. Обновите его и повторите замену.", 409);
      const ids = rows.map(i => i.id);
      await tx.orderItemCheck.deleteMany({ where: { orderItemId: { in: ids } } });
      await tx.orderItemPhoto.deleteMany({ where: { orderItemId: { in: ids } } });
      await tx.orderItem.deleteMany({ where: { orderId: id, id: { in: ids } } });
      for (let slot = 0; slot < 3; slot++) {
        const p = selected[slot]!, previous = rows[slot];
        await tx.orderItem.create({ data: { orderId: id, productId: p.id, productName: p.name, barcode: p.barcode, quantity: packs, price: previous.price, total: packs * previous.price, discount: previous.discount, bonusDiscount: previous.bonusDiscount, noApplyBonuses: previous.noApplyBonuses, giftBundleId: body.data.group, giftRole: previous.giftRole, warehouseQty: Prisma.DbNull } });
      }
      const after = await tx.orderItem.findMany({ where: { orderId: id }, orderBy: { id: "asc" } });
      const changes = diffLines(order.items, after);
      await tx.orderItemChange.createMany({ data: changes.map(change => ({ ...change, orderId: id, side: "staff", actorName: auth.session.login })) });
      await tx.order.update({ where: { id }, data: { total: orderSums(after).total } });
      await tx.orderMessage.create({ data: { orderId: id, source: "customer", isFromPicker: true, userId: auth.session.id, text: await changeChatMessage("staff", auth.session.login, changes) } });
      await tx.adminAuditLog.create({ data: { userId: auth.session.id, userName: auth.session.login, action: "order.perfume-bundle-replaced", entity: "order", entityId: String(id), summary: "Заменены ароматы набора 1+2", before: { group: body.data.group, ids: rows.map(i => i.productId), packs }, after: { ids: body.data.productIds, packs, packPrice: 999 } } });
    });
    if (isMaxmaOrder(order)) await recalcOrderLoyalty(id);
    notifyLater(order.customerId, { kind: "order", title: `Менеджер заменил ароматы в заказе №${id}`, body: "Проверьте новый состав набора 1+2. Цена набора — 999 ₽.", link: `/order/${id}` });
    return NextResponse.json({ success: true, changed: true });
  } catch (e) { if (e instanceof SwapError) return NextResponse.json({ error: e.message }, { status: e.status }); throw e; }
}
export const PUT = lockedByOrderId(replace);
