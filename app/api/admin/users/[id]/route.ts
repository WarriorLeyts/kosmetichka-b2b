import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";
import { createToken, requireAdminRole } from "@/lib/auth";
import { resolveCustomerGroup } from "@/lib/onecManagerGroups";
import { RETAIL_GROUP, assignableGroups } from "@/lib/staffScope";

type Props = {
  params: Promise<{
    id: string;
  }>;
};

// no «Сборщик» (picker) role any more — there are no pickers; admins and managers assemble
const VALID_ROLES = ["manager", "admin", "employee", "hr"];

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const forbidden = () =>
  NextResponse.json({ error: "Недостаточно прав" }, { status: 403 });
const badId = () =>
  NextResponse.json({ error: "Неверный ID" }, { status: 400 });
const notFound = () =>
  NextResponse.json({ error: "Пользователь не найден" }, { status: 404 });

export async function PATCH(request: Request, { params }: Props) {
  // Staff accounts are managed by admins only (same as the /admin/users pages)
  const me = await requireAdminRole();
  if (!me) return forbidden();

  const { id: rawId } = await params;
  const id = parseId(rawId);
  if (!id) return badId();

  const body = await request.json().catch(() => null);
  const { name, login, password, role } = body ?? {};

  if (
    (name !== undefined && name !== null && typeof name !== "string") ||
    (login !== undefined && login !== null && typeof login !== "string") ||
    (password !== undefined && password !== null && typeof password !== "string")
  ) {
    return NextResponse.json({ error: "Неверные данные" }, { status: 400 });
  }

  if (role && !VALID_ROLES.includes(role)) {
    return NextResponse.json(
      { error: "Недопустимая роль. Разрешено: manager, admin" },
      { status: 400 }
    );
  }

  const existing = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true } });
  if (!existing) return notFound();
  if (existing.role === "concept" && (role || body?.oneCGroup || (name !== undefined && !name?.trim()) ||
      (login !== undefined && (!login?.trim() || login.length > 64)) ||
      (password && (password.length < 6 || Buffer.byteLength(password) > 72)))) {
    return NextResponse.json({error:"Проверьте название, логин и пароль магазина. Роль магазина менять нельзя."},{status:400});
  }
  // a manager's 1С group (only a current one, not «Раяна» / «Отдел Продаж»); "" / null — none
  const groupGiven = body?.oneCGroup !== undefined;
  let oneCGroup = typeof body?.oneCGroup === "string" && body.oneCGroup.trim() ? body.oneCGroup.trim() : null;
  if (oneCGroup && oneCGroup !== RETAIL_GROUP) oneCGroup = (await resolveCustomerGroup(oneCGroup))?.name ?? oneCGroup;
  if (oneCGroup && !(await assignableGroups()).includes(oneCGroup)) {
    return NextResponse.json({ error: "Такой группы нет в 1С" }, { status: 400 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = {};

  if (name) data.name = name;
  if (login) {
    const taken = await prisma.user.findFirst({ where: { login, NOT: { id } }, select: { id: true } });
    if (taken) {
      return NextResponse.json(
        { error: "Пользователь с таким логином уже есть" },
        { status: 400 }
      );
    }
    data.login = login;
  }
  if (role) data.role = role;
  // the group belongs to manager accounts only
  if ((role || existing.role) !== "manager") data.oneCGroup = null;
  else if (groupGiven) data.oneCGroup = oneCGroup;

  if (password) {
    data.password = await bcrypt.hash(password, 10);
    data.passwordChangedAt = new Date(); // his other sessions end (lib/auth.ts)
  }

  const saved = await prisma.user.update({
    where: { id },
    data,
  });

  // the admin changed his own password: this device stays signed in, the others end
  if (password && Number(me.id) === id) {
    const token = await createToken({ id: saved.id, email: saved.login, role: saved.role });
    (await cookies()).set("admin_token", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
  }

  return NextResponse.json({ success: true });
}

export async function DELETE(request: Request, { params }: Props) {
  if (!(await requireAdminRole())) return forbidden();

  const { id: rawId } = await params;
  const id = parseId(rawId);
  if (!id) return badId();

  const existing = await prisma.user.findUnique({ where: { id }, select: { id: true, role:true } });
  if (!existing) return notFound();
  if (existing.role === "concept") return forbidden();

  await prisma.user.delete({
    where: { id },
  });

  return NextResponse.json({ success: true });
}
