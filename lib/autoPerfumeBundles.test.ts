import { describe, expect, it } from "vitest";
import { autoPerfumeBundles } from "./autoPerfumeBundles";
import { PERFUME_BUNDLE_PRODUCTS } from "./perfumeBundle";
import { calculateCart } from "./pricing";
import type { Campaign } from "./campaign";
const campaign: Campaign={enabled:true,usePromoPrices:true,name:"Снежная акция",startsAt:"2026-12-01T00:00:00+03:00",endsAt:"2027-01-01T00:00:00+03:00",wholesaleMin:5000,bigWholesaleMin:25000,discountSteps:[{from:300000,percent:3}]};
const now=Date.parse("2026-12-03T12:00:00Z"),eligible=(i:{id:number|string})=>PERFUME_BUNDLE_PRODUCTS.some(p=>p.id===Number(i.id));
const line=(id:number,quantity:number)=>({id,quantity,cartKey:String(id),retailPrice:499,giftBundleId:undefined as string|undefined,giftRole:undefined as string|undefined});
describe("catalogue items automatically form complete perfume packs",()=>{
 it("corrects the screenshot: one chosen pack plus3ordinary bottles cost1998",()=>{const selected=[0,1,2].map((slot)=>({...line(PERFUME_BUNDLE_PRODUCTS[slot].id,1),cartKey:`chosen-${slot}`,giftBundleId:"z26-chosen-test",giftRole:slot?"gift":"paid"}));const all=autoPerfumeBundles([...selected,line(115633,3)],campaign,eligible,now);expect(all).toHaveLength(6);expect(calculateCart(all,{priceType:"retail"},now,campaign).total).toBe(1998);expect(all.filter(i=>i.giftRole==="gift")).toHaveLength(4);expect(new Set(all.map(i=>i.cartKey)).size).toBe(6);});
 it.each([[3,999,0],[4,1498,1],[5,1997,2],[6,1998,0],[7,2497,1],[3000,999000,0]])("quantity%s preserves every bottle and gives every full triple the pack price",(quantity,total,remainder)=>{const items=autoPerfumeBundles([line(115633,quantity)],campaign,eligible,now);expect(items.reduce((s,i)=>s+i.quantity,0)).toBe(quantity);expect(items.filter(i=>!i.giftBundleId).reduce((s,i)=>s+i.quantity,0)).toBe(remainder);expect(calculateCart(items,{priceType:"retail"},now,campaign).total).toBe(total);expect(items.length).toBeLessThanOrEqual(4);});
 it("mixes scents and does not change other products",()=>{const other=line(99,2);const items=autoPerfumeBundles([line(115633,2),line(115634,1),other],campaign,eligible,now);expect(items).toContain(other);expect(items.filter(i=>i.giftBundleId).map(i=>i.id)).toEqual([115633,115633,115634]);});
 it("normalizes once and cannot assign the same key to later new packs",()=>{const first=autoPerfumeBundles([line(115633,3)],campaign,eligible,now);expect(autoPerfumeBundles(first,campaign,eligible,now)).toBe(first);const second=autoPerfumeBundles([...first,line(115633,3)],campaign,eligible,now);expect(new Set(second.map(i=>i.giftBundleId)).size).toBe(2);});
 it("does not auto-group after campaign end or change an incomplete choice",()=>{const rows=[line(115633,3)];expect(autoPerfumeBundles(rows,campaign,eligible,Date.parse(campaign.endsAt!))).toBe(rows);const few=[line(115633,2)];expect(autoPerfumeBundles(few,campaign,eligible,now)).toBe(few);});
});
