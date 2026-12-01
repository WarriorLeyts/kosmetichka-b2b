import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { createProofToken } from "@/lib/proofs";
import { normalizePhone } from "@/lib/phone";
import { getClientIp } from "@/lib/rateLimit";
import { checkLoginLimits, clearLoginAttempts } from "@/lib/loginAttempts";

/** Recover only this application's upload pass; pending applicants cannot sign in yet. */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const raw = typeof body?.login === "string" ? body.login.trim().slice(0, 120) : "";
  const login = raw.includes("@") ? raw.toLowerCase() : normalizePhone(raw.length === 10 ? `8${raw}` : raw);
  const password = typeof body?.password === "string" ? body.password.slice(0, 200) : "";
  const customerId = body?.customerId;
  if (!login || !password || !Number.isSafeInteger(customerId) || customerId <= 0) {
    return NextResponse.json({ error: "Укажите телефон или email и пароль от этой заявки" }, { status: 400 });
  }
  if (!(await checkLoginLimits("login", getClientIp(request), login, 15 * 60_000))) {
    return NextResponse.json({ error: "Слишком много попыток. Подождите 15 минут." }, { status: 429 });
  }
  const customer = await prisma.customer.findUnique({
    where: { id: customerId }, select: { id: true, email: true, phone: true, password: true, isActive: true },
  });
  if (!customer || (login !== customer.email?.toLowerCase() && login !== customer.phone)
    || !(await bcrypt.compare(password, customer.password))) {
    return NextResponse.json({ error: "Телефон, email или пароль не совпадают с этой заявкой" }, { status: 401 });
  }
  if (!customer.isActive) return NextResponse.json({ error: "Аккаунт недоступен. Напишите в поддержку." }, { status: 403 });
  await clearLoginAttempts(`login_acct_${login.toLowerCase()}`);
  return NextResponse.json({ proofToken: await createProofToken(customer.id), proofCustomerId: customer.id }, {
    headers: { "Cache-Control": "no-store" },
  });
}
