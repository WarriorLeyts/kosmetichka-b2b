import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { PERFUME_BUNDLE_PRODUCTS, cartBundlePrice, expandBundleRemovals, perfumeBundleActive, storedBundlePrice } from "./perfumeBundle";
import { validatedBundleLines } from "./perfumeBundleValidation";
import { calculateCart, minOrderFor } from "./pricing";
import type { Campaign } from "./campaign";
const campaign: Campaign = { enabled: true, usePromoPrices: true, name: "Снежная акция", startsAt: "2026-12-01T00:00:00+03:00", endsAt: "2027-01-01T00:00:00+03:00", wholesaleMin: 5000, bigWholesaleMin: 25000, discountSteps: [{ from: 300000, percent: 3 }] };
vi.mock("./campaignSettings", () => ({ getCampaign: async () => campaign }));
vi.mock("./brandVisibility", () => ({ visibleBrandsWhere: async () => ({}) }));
const db = vi.hoisted(() => ({ product: { findMany: vi.fn() } }));
vi.mock("./prisma", () => ({ prisma: db }));
import { priceOrder } from "./orderPricing";
const key = "z26-test-bundle-1";
const source = PERFUME_BUNDLE_PRODUCTS.map(p => ({ ...p, name: p.name, barcode: "1", stock: 100, wholesaleStock: 100, minOrderQty: 1, variants: [], prices: [{ priceType: "retail", price: 333 }, { priceType: "wholesale", price: 333 }, { priceType: "big_wholesale", price: 333 }, { priceType: "promo_retail", price: 499 }] }));
const products = new Map(source.map(p => [p.id, p]));
const input = (ids: number[] = source.slice(0, 3).map(p => p.id), group = key) => ids.map(id => ({ id, quantity: 1, giftBundleId: group, giftRole: "gift", price: 0 }));
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-03T12:00:00Z")); db.product.findMany.mockResolvedValue(source); });
afterEach(() => vi.useRealTimers());
describe("fixed-price gift bundle", () => {
 it("derives one paid and two gifts even if all submitted roles/prices say free", async () => {
  const quote = await priceOrder({ priceType: "retail" }, input());
  expect(quote.lines.map(l => [l.quantity, l.price, l.total, l.giftRole])).toEqual([[1,999,999,"paid"],[1,0,0,"gift"],[1,0,0,"gift"]]);
  expect(quote.pricing.total).toBe(999);
  expect(minOrderFor({ priceType: "retail" }, input())).toBe(999);
 });
 it.each(["retail", "discount", "wholesale", "big_wholesale", "franchise"])("retains 999 for the %s customer", async priceType => { expect((await priceOrder({ priceType }, input())).pricing.total).toBe(999); });
 it("allows any mixture and repeated scents, but checks stock summed across all groups and ordinary lines", async () => {
  expect((await priceOrder({ priceType: "retail" }, input([source[0].id, source[0].id, source[0].id]))).pricing.total).toBe(999);
  db.product.findMany.mockResolvedValue([{ ...source[0], stock: 2 }]);
  await expect(priceOrder({ priceType: "retail" }, input([source[0].id, source[0].id, source[0].id]))).rejects.toThrow("в наличии 2");
 });
 it("two packs cost1998 and cannot merge into a single three-item group", async () => {
  expect((await priceOrder({ priceType: "retail" }, [...input(),...input(undefined,"z26-test-bundle-2")])).pricing.total).toBe(1998);
  expect(() => validatedBundleLines([...input(),...input()],products,campaign)).toThrow("ровно три");
 });
 it.each([input().slice(0,2), [...input(),input()[0]], [{ ...input()[0], quantity: 3 }], input().map(i => ({ ...i, id: 1 })), input().map(i => ({ ...i, variantName: "other" }))].map(items => [items]))("rejects incomplete, oversized, counterfeit or variant groups", items => { expect(() => validatedBundleLines(items,products,campaign)).toThrow(); });
 it("does not turn normal single bottles into gifts or overwrite their 1C prices", async () => { const q=await priceOrder({ priceType:"retail" },[{id:source[0].id,quantity:1,price:0}]);expect(q.lines[0].price).toBe(499);expect(q.lines[0].giftBundleId).toBeUndefined(); });
 it("rejects new groups at Moscow campaign end, while committed gift prices remain fixed", () => {
  const end=Date.parse("2027-01-01T00:00:00+03:00");expect(perfumeBundleActive(campaign,end-1)).toBe(true);expect(perfumeBundleActive(campaign,end)).toBe(false);
  expect(() => validatedBundleLines(input(),products,campaign,end)).toThrow("завершена");
  expect(cartBundlePrice({giftBundleId:key,giftRole:"gift"},campaign,end)).toBeNull();expect(storedBundlePrice({giftBundleId:key,giftRole:"gift"})).toBe(0);
 });
 it("excludes the bundle from extra wholesale discounts, while counting999 toward thresholds", () => {
  const bundle=input().map((i,n)=>({...i,giftRole:n?"gift":"paid"}));
  const quote=calculateCart([...bundle,{wholesalePrice:300000,bigWholesalePrice:300000,quantity:1}],{priceType:"wholesale"},Date.now(),campaign);
  expect(quote.subtotal).toBe(300999);expect(quote.discount).toBe(9000);expect(quote.total).toBe(291999);
 });
 it("removes a full group when any of its gift or paid lines is removed", () => {
  const lines=[{id:1,giftBundleId:key},{id:2,giftBundleId:key},{id:3,giftBundleId:key},{id:4}];expect(expandBundleRemovals(lines,[2]).sort()).toEqual([1,2,3]);
 });
});

it("server reprices catalogue quantity3 as a complete pack without client hints",async()=>{const q=await priceOrder({priceType:"retail"},[{id:source[0].id,quantity:3}]);expect(q.lines.map(l=>l.price)).toEqual([999,0,0]);expect(q.pricing.total).toBe(999);});
it("server supports bulk packs and checks total stock",async()=>{const q=await priceOrder({priceType:"wholesale"},[{id:source[0].id,quantity:6}]);expect(q.lines.map(l=>[l.quantity,l.price])).toEqual([[2,999],[2,0],[2,0]]);expect(q.pricing.total).toBe(1998);});
