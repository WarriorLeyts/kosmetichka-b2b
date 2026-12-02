import { LEGACY_CAMPAIGN } from "@/lib/campaign";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "t" }) }) }));
vi.mock("@/lib/auth", () => ({ requireAdmin: vi.fn(async () => ({ id: 1, role: "manager" })) }));
vi.mock("@/lib/staffScope", () => ({ staffSeesOrder: async () => true }));
vi.mock("@/lib/maxmaOrders", () => ({ isMaxmaOrder: () => false }));
vi.mock("@/lib/orderTier", () => ({ orderTier: vi.fn(() => "retail"), repriceOrder: vi.fn(async () => null) }));
vi.mock("@/lib/orderChanges", () => ({ logOrderChanges: vi.fn(async () => []), orderChanges: vi.fn(async () => ({})) }));
vi.mock("@/lib/productRequest", () => ({ productRequestAdded: vi.fn(async () => false), markProductRequestAdded: vi.fn() }));
const db = vi.hoisted(() => ({
  order: { findUnique: vi.fn(), update: vi.fn(async () => ({})) },
  orderItem: { findMany: vi.fn(async () => []), update: vi.fn(async () => ({})), create: vi.fn(async () => ({})) },
  orderItemCheck: { deleteMany: vi.fn(async () => ({})) },
  product: { findMany: vi.fn(async () => [{ id: 999, name: "Новый товар", universalPromoRetail: false, barcode: null, images: [], prices: [{ priceType: "retail", price: 100 }], variants: [] }]) },
  productImage: { findMany: vi.fn(async () => []) },
  user: { findUnique: vi.fn(async () => ({ name: "Менеджер" })) },
  $transaction: vi.fn(async (ops: unknown[]) => Promise.all(ops)),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
import { PUT } from "./route";
import { orderTier } from "@/lib/orderTier";

const items = Array.from({ length: 148 }, (_, n) => ({ id: n + 1, productId: n + 1, productName: `Товар ${n + 1}`, quantity: 2, price: 100, total: 200, variantName: null }));
const call = (body: object) => PUT(new NextRequest("https://x/api/admin/orders/7/items", { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id: "7" }) });
beforeEach(() => { vi.clearAllMocks(); vi.mocked(orderTier).mockReturnValue("retail"); db.order.findUnique.mockResolvedValue({ id: 7, customerId: 1, status: "assembly", customer: { priceType: "retail" }, items }); });

describe("only edited lines lose their assembly mark", () => {
  it("a manager can add a product without photos while keeping every existing assembly mark", async () => {
    expect((await call({ items, newItems: [{ productId: 999, productName: "Новый товар", quantity: 1 }] })).status).toBe(200);
    expect(db.orderItemCheck.deleteMany).not.toHaveBeenCalled();
    expect(db.orderItem.create).toHaveBeenCalledTimes(1);
  });
  it("a changed quantity clears only that line", async () => {
    expect((await call({ items: items.map((i) => i.id === 42 ? { ...i, quantity: 3 } : i) })).status).toBe(200);
    expect(db.orderItemCheck.deleteMany).toHaveBeenCalledTimes(1);
    expect(db.orderItemCheck.deleteMany).toHaveBeenCalledWith({ where: { orderItemId: { in: [42] } } });
  });
  it("a changed variant clears only that line even with the same quantity", async () => {
    expect((await call({ items: items.map((i) => i.id === 42 ? { ...i, variantName: "Другой оттенок" } : i) })).status).toBe(200);
    expect(db.orderItemCheck.deleteMany).toHaveBeenCalledTimes(1);
    expect(db.orderItemCheck.deleteMany).toHaveBeenCalledWith({ where: { orderItemId: { in: [42] } } });
  });
});

vi.mock("@/lib/campaignSettings", () => ({ getCampaign: async () => LEGACY_CAMPAIGN }));

it("a manager adds an eligible perfume to the existing order at the shared promotional price",async()=>{
 const clock=vi.spyOn(Date,"now").mockReturnValue(Date.parse("2026-11-20T12:00:00+03:00"));
 try{vi.mocked(orderTier).mockReturnValue("wholesale");db.product.findMany.mockResolvedValueOnce([{id:999,name:"Парфюм",universalPromoRetail:true,barcode:null,images:[],variants:[],prices:[{priceType:"retail",price:1200},{priceType:"discount",price:599},{priceType:"wholesale",price:499},{priceType:"big_wholesale",price:449},{priceType:"promo_retail",price:429}]}]);expect((await call({items,newItems:[{productId:999,quantity:3}]})).status).toBe(200);expect(db.orderItem.create).toHaveBeenCalledWith({data:expect.objectContaining({orderId:7,productId:999,quantity:3,price:429,total:1287})});expect(db.product.findMany).toHaveBeenCalledWith(expect.objectContaining({select:expect.objectContaining({universalPromoRetail:true})}));}finally{clock.mockRestore();}
});
