import { managerGroupRegistry } from "@/lib/onecManagerGroups";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ANY_STAFF, getStaffPayload, requireStaff } from "../_auth";
import { needsRenewal, renewSession } from "@/lib/sessionRenew";
import { ROLE_LABELS } from "../_shared";

// GET /api/team/me — the logged-in staff user
export async function GET() {
  const auth = await requireStaff(ANY_STAFF);
  if (!auth.ok) return auth.response;

  await managerGroupRegistry(true);
  const user = await prisma.user.findUnique({
    where: { id: auth.session.id },
    select: { id: true, name: true, login: true, role: true, oneCGroup: true, createdAt: true },
  });
  // Token is still valid but the account was deleted
  if (!user) return NextResponse.json({ error: "Не авторизован" }, { status: 401 });
  // an active employee stays signed in (lib/sessionRenew.ts)
  if (needsRenewal((await getStaffPayload())?.iat)) await renewSession("admin_token", { id: user.id, email: user.login, role: user.role });

  return NextResponse.json({
    id: user.id,
    name: user.name,
    login: user.login,
    role: user.role,
    roleLabel: ROLE_LABELS[user.role] ?? user.role,
    tokenRole: auth.session.role,
    // a manager: his 1С group — he sees only its customers and their orders
    oneCGroup: user.oneCGroup ?? null,
    createdAt: user.createdAt.toISOString(),
  });
}
