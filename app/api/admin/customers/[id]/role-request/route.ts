import { NextResponse } from "next/server";
import { requireAdmin, requireAdminRole } from "@/lib/auth";
import { decideRoleRequest } from "@/lib/roleRequest";

type Props = { params: Promise<{ id: string }> };

/** POST /api/admin/customers/:id/role-request { action: "approve" | "reject" } — see lib/roleRequest.ts */
export async function POST(request: Request, { params }: Props) {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Не авторизован" }, { status: 401 });
  // managers only view customers: approving and editing is for the admin
  if (!(await requireAdminRole())) return NextResponse.json({ error: "Только администратор может подтверждать и изменять клиентов" }, { status: 403 });
  const { id } = await params;
  const customerId = Number(id);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return NextResponse.json({ error: "Неверный id" }, { status: 400 });
  }
  const body = await request.json().catch(() => ({}));
  const action = body?.action;
  if (action !== "approve" && action !== "reject") {
    return NextResponse.json({ error: "Неизвестное действие" }, { status: 400 });
  }

  let decided;
  try {
    decided = await decideRoleRequest(customerId, action);
  } catch (e) {
    const { TransferConflict } = await import("@/lib/retailTransfer");
    if (e instanceof TransferConflict) return NextResponse.json({ error: e.message }, { status: 409 });
    console.error("[role-request]", customerId, e instanceof Error ? e.name : "unknown");
    return NextResponse.json({error:"Не удалось обработать заявку. Обновите данные и повторите."}, {status:503});
  }
  if (!decided) {
    return NextResponse.json({ error: "Заявки нет" }, { status: 409 });
  }
  return NextResponse.json({ success: true });
}
