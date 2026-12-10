const staffContext = vi.hoisted(() => ({ role: 'none', visible: false }));
vi.mock('../../team/_auth', () => ({ ADMIN_MANAGER: ['admin','manager'], requireStaff: async (roles: string[]) => roles.includes(staffContext.role) ? {ok:true,session:{id:7,role:staffContext.role}} : {ok:false,response:Response.json({error:'Forbidden'},{status:401})} }));
vi.mock('@/lib/staffScope', () => ({ staffSeesCustomer: async () => staffContext.visible }));
vi.mock("@/lib/brandVisibility", () => ({ visibleBrandsWhere: async () => ({}) }));
import { LEGACY_CAMPAIGN } from "@/lib/campaign";
import { describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  product: { groupBy: vi.fn() },
  brand: { findMany: vi.fn() },
  customer: { findUnique: vi.fn() },
  productPrice: { findMany: vi.fn(async () => []) },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

import { GET } from "./route";

describe("catalog brand facets", () => {
  it("coalesces identical simultaneous HTTP requests without reusing a completed result", async () => {
    db.product.groupBy.mockClear();
    db.product.groupBy.mockResolvedValue([]);
    db.brand.findMany.mockResolvedValue([]);
    const url = "http://x/api/catalog/products?facets=brand&search=concurrent";
    const responses = await Promise.all(Array.from({ length: 7 }, () => GET(new Request(url))));
    expect(db.product.groupBy).toHaveBeenCalledTimes(1);
    expect(await Promise.all(responses.map((r) => r.json()))).toEqual(Array(7).fill({ brands: [] }));
    await GET(new Request(url));
    expect(db.product.groupBy).toHaveBeenCalledTimes(2);
  });
  it("brands of the found products, the chosen brand ignored, most products first", async () => {
    db.product.groupBy.mockResolvedValue([
      { brandGuid: "p", _count: { _all: 18 } },
      { brandGuid: "h", _count: { _all: 24 } },
      { brandGuid: "x", _count: { _all: 3 } },
    ]);
    db.brand.findMany.mockResolvedValue([
      { guid: "p", name: "Pantene" },
      { guid: "h", name: "Head & Shoulders" },
      { guid: "x", name: "  " },
    ]);
    const res = await GET(new Request("http://x/api/catalog/products?facets=brand&search=шампунь&brandGuid=p"));
    const body = await res.json();
    expect(body.brands).toEqual([
      { guid: "h", name: "Head & Shoulders", count: 24 },
      { guid: "p", name: "Pantene", count: 18 },
    ]);
    const where = db.product.groupBy.mock.calls[0][0].where;
    expect(where.brandGuid).toEqual({ not: null });
    expect(where.AND).toBeTruthy(); // the search stays
  });
});

describe("promotion filter combined with catalog filters",()=>{
  it("keeps the search and appends the role-scoped promotion predicate",async()=>{
    const clock=vi.spyOn(Date,"now").mockReturnValue(Date.parse("2026-11-13T12:00:00+03:00"));
    try {
      db.product.groupBy.mockResolvedValue([]);db.brand.findMany.mockResolvedValue([]);
      await GET(new Request("http://x/api/catalog/products?facets=brand&quick=promo&search=тонер"));
      const where=db.product.groupBy.mock.calls.at(-1)![0].where;
      expect(where.hidden).toBe(false);
      expect(where.AND).toHaveLength(3);
      expect(where.AND[2]).toEqual({prices:{some:{priceType:{in:["promo_retail","promo_discount"]},price:{gt:0}}}});
    }finally{clock.mockRestore();}
  });
});

vi.mock("@/lib/campaignSettings", () => ({ getCampaign: async () => LEGACY_CAMPAIGN }));

vi.mock("@/lib/arrivals", async (original) => ({
  ...await original<typeof import("@/lib/arrivals")>(),
  listArrivals: vi.fn(async () => [
    { productId: 11, isNew: true, arrivedAt: new Date(), places: ["shop"] },
    { productId: 22, isNew: false, arrivedAt: new Date(), places: ["shop"] },
  ]),
}));

describe("arrival quick filters", () => {
  it.each([["new", [11]], ["back", [22]], ["new&quick=back", [11, 22]]])("filters the full catalog and facets by %s", async (quick, ids) => {
    db.product.groupBy.mockResolvedValue([]);
    db.brand.findMany.mockResolvedValue([]);
    await GET(new Request(`http://x/api/catalog/products?facets=brand&quick=${quick}&search=крем`));
    const where = db.product.groupBy.mock.calls.at(-1)![0].where;
    expect(where.id).toEqual({ in: ids });
    expect(where.AND).toBeTruthy();
    expect(where.hidden).toBe(false);
  });
});

describe('staff selects a customer for order catalog',()=>{
 it('does not trust forCustomer without a staff session',async()=>{staffContext.role='none';expect((await GET(new Request('https://x/api/catalog/products?forCustomer=3'))).status).toBe(401);});
 it('rejects another managers customer before reading products',async()=>{staffContext.role='manager';staffContext.visible=false;const before=db.product.groupBy.mock.calls.length;expect((await GET(new Request('https://x/api/catalog/products?forCustomer=3&facets=brand'))).status).toBe(404);expect(db.product.groupBy.mock.calls.length).toBe(before);staffContext.role='none';});
 it('uses the selected customer tariff and ordinary catalog restrictions',async()=>{staffContext.role='manager';staffContext.visible=true;db.customer.findUnique.mockResolvedValue({priceType:'wholesale',loyaltyCard:null,maxmaDiscount:false});db.product.groupBy.mockResolvedValue([]);const r=await GET(new Request('https://x/api/catalog/products?forCustomer=3&facets=brand'));expect(r.status).toBe(200);expect(db.customer.findUnique.mock.calls.at(-1)?.[0].where.id).toBe(3);expect(db.product.groupBy.mock.calls.at(-1)?.[0].where.hidden).toBe(false);staffContext.role='none';staffContext.visible=false;});
});
