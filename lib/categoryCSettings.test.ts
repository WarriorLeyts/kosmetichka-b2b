import { beforeEach, expect, it, vi } from "vitest";
import { CATEGORY_C_SETTINGS_KEY, CATEGORY_C_VALUES_KEY, loadCategoryCSettings, persistCategoryCValues, readCategoryCSettings } from "../scripts/category-c-settings.js";
import { CATEGORY_C_MEGA_DECEMBER as DEC } from "../scripts/category-c.js";
import { ORIGINAL_PERFUME_CATEGORY, refreshWholesaleStock, shopReserve } from "../scripts/wholesale-stock-policy.js";
const NOV = "693c63d7-dab2-11f1-b22d-10ffe0cbb38c";
const policy = { visible: true, valueRefs: [NOV], sellEntireStock: true };
const db = vi.hoisted(() => ({ cmsSetting: { findUnique: vi.fn(), upsert: vi.fn() }, product: { findMany: vi.fn(), updateMany: vi.fn(), groupBy: vi.fn() }, category: { findMany: vi.fn() }, productWarehouseStock: { findMany: vi.fn() } }));
vi.mock("./prisma", () => ({ prisma: db }));
import { categoryCOptions } from "./categoryCSettings";
import { orderSplits, SHOP_WAREHOUSE } from "./orderWarehouses";
beforeEach(() => { vi.resetAllMocks(); db.cmsSetting.findUnique.mockResolvedValue({ value: policy }); db.category.findMany.mockResolvedValue([]); db.product.updateMany.mockResolvedValue({ count: 1 }); });
it("absent settings preserve the existing December behaviour; explicit disabled settings remain disabled", () => {
  expect(readCategoryCSettings(null)).toEqual({ visible: true, sellEntireStock: true, valueRefs: [DEC] });
  expect(readCategoryCSettings({ visible: false, sellEntireStock: false, valueRefs: [] })).toEqual({ visible: false, sellEntireStock: false, valueRefs: [] });
  expect(() => readCategoryCSettings({ visible: true, valueRefs: ["December"] })).toThrow();
});
it("loads the admin setting without substituting defaults on a database failure", async () => {
  expect(await loadCategoryCSettings(db)).toEqual(policy);
  db.cmsSetting.findUnique.mockRejectedValue(new Error("unavailable"));
  await expect(loadCategoryCSettings(db)).rejects.toThrow("unavailable");
});
it("switches the full-stock exception to the chosen reference, and can disable it independently of listing", () => {
  expect(shopReserve({ categoryCMegaRef: NOV }, new Set(), policy)).toBe(0);
  expect(shopReserve({ categoryCMegaRef: DEC }, new Set(), policy)).toBe(12);
  expect(shopReserve({ categoryCMegaRef: NOV }, new Set(), { ...policy, visible: false })).toBe(0);
  expect(shopReserve({ categoryCMegaRef: NOV }, new Set(), { ...policy, sellEntireStock: false })).toBe(12);
  expect(shopReserve({ categoryGuid: ORIGINAL_PERFUME_CATEGORY }, new Set([ORIGINAL_PERFUME_CATEGORY]), { ...policy, sellEntireStock: false })).toBe(0);
});
it("permits multiple selected values", () => {
  for (const ref of [NOV, DEC]) expect(shopReserve({ categoryCMegaRef: ref }, new Set(), { ...policy, valueRefs: [NOV, DEC] })).toBe(0);
});
it("recalculates the former and new selection from the same settings", async () => {
  db.product.findMany.mockResolvedValue([{ id: 1, stock: 5, wholesaleStock: 5, categoryCMegaRef: DEC, warehouseStock: [] }, { id: 2, stock: 3, wholesaleStock: 0, categoryCMegaRef: NOV, warehouseStock: [] }]);
  expect(await refreshWholesaleStock(db)).toEqual({ checked: 2, changed: 2, skipped: 0 });
  expect(db.product.updateMany.mock.calls.map(([arg]) => arg.data)).toEqual([{ wholesaleStock: 0 }, { wholesaleStock: 3 }]);
});
it("assembly uses the selected setting rather than a hardcoded December exception", async () => {
  db.product.findMany.mockResolvedValue([{ id: 1, stock: 5, categoryCMegaRef: NOV }]);
  db.productWarehouseStock.findMany.mockResolvedValue([{ product: { id: 1 }, warehouseGuid: SHOP_WAREHOUSE, qty: 5 }]);
  expect((await orderSplits([{ id: 10, productId: 1, quantity: 5 }])).get(10)).toMatchObject({ shop: 5, stock: 0, shopKeep: 0 });
});
it("1C dictionary updates never overwrite active values chosen by the administrator; empty delta preserves dictionary", async () => {
  await persistCategoryCValues(db, new Map([[NOV, "Ноябрь"]]));
  expect(db.cmsSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: CATEGORY_C_VALUES_KEY } }));
  expect(db.cmsSetting.upsert.mock.calls.some(([arg]) => arg.where.key === CATEGORY_C_SETTINGS_KEY)).toBe(false);
  vi.clearAllMocks(); await persistCategoryCValues(db, new Map()); expect(db.cmsSetting.upsert).not.toHaveBeenCalled();
});

it("uses current 1C labels and sums product counts while a renamed value is being exchanged", async () => {
  db.cmsSetting.findUnique.mockResolvedValue({ value: [{ ref: NOV, label: "Ноябрь" }] });
  db.product.groupBy.mockResolvedValue([{ categoryCMegaRef: NOV, categoryCMega: "Старое название", _count: { _all: 2 } }, { categoryCMegaRef: NOV, categoryCMega: "Ноябрь", _count: { _all: 3 } }]);
  expect(await categoryCOptions()).toEqual([{ ref: NOV, label: "Ноябрь", count: 5 }]);
});
