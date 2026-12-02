import { beforeEach, describe, expect, it, vi } from "vitest";
import { CATEGORY_C_MEGA_PROPERTY as PROP, CATEGORY_C_MEGA_DECEMBER as DEC, categoryCMegaImport, syncCategoryCMega } from "../scripts/category-c.js";
import { originalPerfumeCategories, shopReserve, refreshWholesaleStock } from "../scripts/wholesale-stock-policy.js";
import { wholesaleAvailable } from "../scripts/onec-helpers.js";
import { withFlatPrices } from "./utils";
import { LEGACY_CAMPAIGN } from "./campaign";
vi.mock("@/lib/brandVisibility", () => ({ visibleBrandsWhere: async () => ({}) }));
vi.mock("./campaignSettings", () => ({ getCampaign: async () => LEGACY_CAMPAIGN }));
import { priceOrder } from "./orderPricing";
const db = vi.hoisted(() => ({ category: { findMany: vi.fn() }, product: { findMany: vi.fn(), updateMany: vi.fn() }, productWarehouseStock: { findMany: vi.fn() } }));
vi.mock("./prisma", () => ({ prisma: db }));
import { orderSplits, SHOP_WAREHOUSE as SHOP, STOCK_WAREHOUSE as STOCK } from "./orderWarehouses";
const classifier = { Свойства: { Свойство: { Ид: PROP, ВариантыЗначений: { Справочник: [{ ИдЗначения: DEC, Значение: "Декабрь" }, { ИдЗначения: "nov", Значение: "Ноябрь" }] } } } };
const product = (id: string, value: string) => ({ ЗначенияСвойств: { ЗначенияСвойства: { Ид: id, Значение: value } } });
beforeEach(() => { vi.resetAllMocks(); db.category.findMany.mockResolvedValue([]); db.product.updateMany.mockResolvedValue({ count: 1 }); });
describe("authoritative MEGA classification", () => {
  it("imports the exact property and resolves its reference label", () => {
    expect(categoryCMegaImport(product(PROP, DEC), classifier)).toEqual({ categoryCMega: "Декабрь", categoryCMegaRef: DEC });
    expect(categoryCMegaImport(product("rose-property", DEC), classifier)).toEqual({});
    expect(categoryCMegaImport(product(PROP, "nov"), classifier)).toEqual({ categoryCMega: "Ноябрь", categoryCMegaRef: "nov" });
  });
  it("preserves omitted delta values, clears explicit empty and authoritative full omissions", () => {
    expect(categoryCMegaImport({}, classifier)).toEqual({});
    expect(categoryCMegaImport({}, {}, true)).toEqual({});
    expect(categoryCMegaImport({}, classifier, true)).toEqual({ categoryCMega: null, categoryCMegaRef: null });
    expect(categoryCMegaImport(product(PROP, ""), classifier)).toEqual({ categoryCMega: null, categoryCMegaRef: null });
  });
  it("grants no reserve only to the exact December MEGA reference", () => {
    const categories = originalPerfumeCategories([]);
    expect(shopReserve({ categoryCMegaRef: DEC }, categories)).toBe(0);
    for (const p of [{ categoryCMega: "Декабрь" }, { categoryCMegaRef: "nov" }, { categoryGuid: DEC }, { categoryCRoseRef: DEC }]) expect(shopReserve(p, categories)).toBe(12);
  });
  it.each([0, 1, 3, 5, 11, 12, 13])("permits all %i shop units, including a zero remainder", qty => {
    const keep = shopReserve({ categoryCMegaRef: DEC }, new Set());
    expect(wholesaleAvailable(qty, [{ guid: SHOP, qty }], SHOP, keep)).toBe(qty);
    expect(wholesaleAvailable(qty, null, SHOP, keep)).toBe(qty);
    expect(wholesaleAvailable(qty, [{ guid: SHOP, qty }], SHOP)).toBe(Math.max(0, qty - 12));
  });
  it("refreshes customer availability without changing stock, prices or hidden state", async () => {
    db.product.findMany.mockResolvedValue([{ id: 1, stock: 5, wholesaleStock: 0, categoryCMegaRef: DEC, hidden: true, warehouseStock: [{ warehouseGuid: SHOP, qty: 3 }, { warehouseGuid: STOCK, qty: 2 }] }]);
    await refreshWholesaleStock(db);
    expect(db.product.updateMany).toHaveBeenCalledWith({ where: { id: 1, stock: 5, wholesaleStock: 0, categoryCMegaRef: DEC }, data: { wholesaleStock: 5 } });
  });
  it("suggests all five from the shop on assembly instead of creating warehouse shortage", async () => {
    db.product.findMany.mockResolvedValue([{ id: 1, stock: 5, categoryCMegaRef: DEC }]);
    db.productWarehouseStock.findMany.mockResolvedValue([{ product: { id: 1 }, warehouseGuid: SHOP, qty: 5 }]);
    expect((await orderSplits([{ id: 10, productId: 1, quantity: 5 }])).get(10)).toMatchObject({ shop: 5, stock: 0, shopQty: 5, shopKeep: 0, primary: "shop", onlyStock: false });
  });
  it("keeps internal classification out of customer product payloads", () => {
    const flat = withFlatPrices({ id: 1, prices: [], categoryCMega: "Декабрь", categoryCMegaRef: DEC });
    expect(flat).not.toHaveProperty("categoryCMega"); expect(flat).not.toHaveProperty("categoryCMegaRef"); expect(flat.id).toBe(1);
  });
  it("fully reconciles classification with CAS, including cleared properties", async () => {
    db.product.findMany.mockResolvedValue([{ id: 1, guid: "one", categoryCMega: null, categoryCMegaRef: null }, { id: 2, guid: "two", categoryCMega: "Декабрь", categoryCMegaRef: DEC }]);
    expect(await syncCategoryCMega(db, [{ Ref_Key: "one", Свойство_Key: PROP, Значение: DEC }], new Map())).toEqual({ checked: 2, source: 1, changed: 2, skipped: 0 });
    expect(db.product.updateMany).toHaveBeenLastCalledWith({ where: { id: 2, categoryCMega: "Декабрь", categoryCMegaRef: DEC }, data: { categoryCMega: null, categoryCMegaRef: null } });
  });
  it("rejects unexpected rows and duplicates before any write", async () => {
    await expect(syncCategoryCMega(db, [{ Ref_Key: "one", Свойство_Key: "rose" }], new Map())).rejects.toThrow();
    await expect(syncCategoryCMega(db, [1, 2].map(() => ({ Ref_Key: "one", Свойство_Key: PROP })), new Map())).rejects.toThrow();
    expect(db.product.updateMany).not.toHaveBeenCalled();
  });
});


describe("checkout availability shared by website and customer apps", () => {
  beforeEach(() => {
    db.product.findMany.mockResolvedValue([{ id: 1, guid: "gift", name: "Набор", categoryCMegaRef: DEC, categoryCMega: "Декабрь", stock: 5,
      wholesaleStock: wholesaleAvailable(5, null, SHOP, shopReserve({ categoryCMegaRef: DEC }, new Set())),
      minOrderQty: 1, variants: [], prices: [{ priceType: "wholesale", price: 2000 }, { priceType: "retail", price: 2860 }] }]);
  });
  it("accepts all five December units during checkout", async () => {
    expect((await priceOrder({ priceType: "wholesale" }, [{ id: 1, quantity: 5 }])).lines[0]).toMatchObject({ quantity: 5, price: 2000, total: 10000 });
  });
  it("does not allow six when only five actually remain", async () => {
    await expect(priceOrder({ priceType: "wholesale" }, [{ id: 1, quantity: 6 }])).rejects.toThrow("в наличии 5 шт.");
  });
  it("counts duplicate lines together instead of exceeding the physical remainder", async () => {
    await expect(priceOrder({ priceType: "wholesale" }, [{ id: 1, quantity: 3 }, { id: 1, quantity: 3 }])).rejects.toThrow("в наличии 5 шт.");
  });
});
