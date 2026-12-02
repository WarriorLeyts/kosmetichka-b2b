import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ role: "manager" }));
const db = vi.hoisted(() => ({ product: { findMany: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("../_auth", () => ({ ADMIN_MANAGER: ["admin", "manager"], requireStaff: vi.fn(async (roles: string[]) => roles.includes(state.role) ? { ok: true, session: { id: 1, role: state.role } } : { ok: false, response: new Response(null, { status: state.role ? 403 : 401 }) }) }));
import { GET } from "./route";
import { CATEGORY_C_MEGA_DECEMBER } from "@/scripts/category-c.js";
beforeEach(() => { vi.clearAllMocks(); state.role = "manager"; db.product.findMany.mockResolvedValue([{ id: 1, name: "Набор", categoryCMega: "Декабрь", wholesaleStock: 5, prices: [{ price: 2860 }], images: [], brand: { name: "Icon skin" }, barcodes: [{ barcode: "123" }], barcode: "456" }]); });
it.each(["admin", "manager"])("%s sees December products even below twelve, with searchable barcodes", async role => {
  state.role = role; const r = await GET(); expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toContain("no-store");
  expect(await r.json()).toMatchObject({ total: 1, items: [{ id: 1, stock: 5, categoryCMega: "Декабрь", barcodes: ["456", "123"] }] });
  expect(db.product.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { categoryCMegaRef: { in: [CATEGORY_C_MEGA_DECEMBER] } } }));
});
it.each(["", "customer", "picker"])("blocks %s before reading the internal catalogue", async role => { state.role = role; expect((await GET()).status).toBe(role ? 403 : 401); expect(db.product.findMany).not.toHaveBeenCalled(); });
