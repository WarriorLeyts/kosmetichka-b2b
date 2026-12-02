import { describe, expect, it } from 'vitest';
import { priceFor, calculateCart, cleanPromoSnapshot } from './pricing';
import { withFlatPrices } from './utils';
import type { Campaign } from './campaign';
const campaign: Campaign = { enabled:true,name:'Снежная акция',startsAt:'2026-12-01T00:00:00+03:00',endsAt:'2027-01-01T00:00:00+03:00',usePromoPrices:true,wholesaleMin:5000,bigWholesaleMin:25000,discountSteps:[{from:300000,percent:3}] };
const now=Date.parse('2026-12-02T12:00:00+03:00');
const perfume={universalPromoRetail:true,retailPrice:1200,discountPrice:599,wholesalePrice:499,bigWholesalePrice:449,franchisePrice:250,promoRetailPrice:429,promoDiscountPrice:399,promoWholesalePrice:390};
describe('shared retail perfume promotion',()=>{
 it.each(['guest','retail','discount','wholesale','big_wholesale'] as const)('429 for %s, even when another promo tariff exists',type=>expect(priceFor(perfume,type,now,campaign)).toBe(429));
 it('does not override franchise',()=>expect(priceFor(perfume,'franchise',now,campaign)).toBe(250));
 it('keeps cosmetics and excluded original perfumes on their own tariffs',()=>{const p={...perfume,universalPromoRetail:false};expect(priceFor(p,'wholesale',now,campaign)).toBe(390);expect(priceFor(p,'big_wholesale',now,campaign)).toBe(449);});
 it('expires at campaign end and can be disabled',()=>{expect(priceFor(perfume,'wholesale',Date.parse(campaign.endsAt!),campaign)).toBe(499);expect(priceFor(perfume,'wholesale',now,{...campaign,enabled:false})).toBe(499);});
 it.each([0,null,NaN])('missing/invalid promo retail %s preserves own tariff',value=>expect(priceFor({...perfume,promoRetailPrice:value},'wholesale',now,campaign)).toBe(390));
 it('does not add the extra 3% to shock perfume',()=>{const r=calculateCart([{...perfume,quantity:1000}],{priceType:'wholesale'},now,campaign);expect(r).toMatchObject({subtotal:429000,total:429000,eligibleSubtotal:0,discount:0});});
 it('flattens effective fields for older clients while retaining ordinary prices',()=>{const result=withFlatPrices({universalPromoRetail:true,prices:[{priceType:'retail',price:1200},{priceType:'wholesale',price:499},{priceType:'big_wholesale',price:449},{priceType:'promo_retail',price:429}]},{...campaign,startsAt:null,endsAt:null});expect(result).toMatchObject({retailPrice:429,wholesalePrice:429,bigWholesalePrice:429,regularPrices:{retailPrice:1200,wholesalePrice:499,bigWholesalePrice:449}});});
 it('keeps the eligibility flag in saved cart metadata',()=>expect(cleanPromoSnapshot(perfume)).toHaveProperty('universalPromoRetail',true));
});
