import { beforeEach, expect, it, vi } from 'vitest';
const db=vi.hoisted(()=>({cmsSetting:{findMany:vi.fn()},customer:{findUnique:vi.fn()},productArrival:{findMany:vi.fn()},product:{findUnique:vi.fn(),findMany:vi.fn()}}));
vi.mock('@/lib/prisma',()=>({prisma:db}));
vi.mock('@/lib/arrivalSettings',()=>({getArrivalSettings:async()=>({newDays:10,backDays:10}),arrivalWindows:()=>({since:new Date('2026-12-01T00:00:00Z')}),arrivalKindOf:()=> 'new'}));
import {arrivalLabels,listArrivals} from './arrivals';
import {relatedIds} from './related';
import {invalidateBrandVisibility} from './brandVisibility';
import {brandVisibilityWhere} from '@/scripts/catalog-visibility.js';
beforeEach(()=>{vi.clearAllMocks();invalidateBrandVisibility();db.cmsSetting.findMany.mockResolvedValue([{key:'catalog:hidden-brand:angiopharm'},{key:'catalog:hidden-brand:other'}]);db.customer.findUnique.mockResolvedValue({angiopharmAccess:false});db.productArrival.findMany.mockResolvedValue([]);db.product.findUnique.mockResolvedValue({id:1,categoryGuid:'face',brandGuid:'angio',prices:[],relatedIds:[]});db.product.findMany.mockResolvedValue([]);});
it('includes Angiopharm in staff arrival filters while preserving customer exclusions',async()=>{
 await listArrivals({wholesale:false,staff:true});expect(db.productArrival.findMany.mock.calls.at(-1)?.[0].where.product.AND).toEqual([brandVisibilityWhere(['other'])]);
 await listArrivals({wholesale:false,customerId:7});expect(db.productArrival.findMany.mock.calls.at(-1)?.[0].where.product.AND).toEqual([brandVisibilityWhere(['angiopharm','other'])]);
});
it('keeps staff arrival label caches separate from customer labels',async()=>{
 db.productArrival.findMany.mockResolvedValue([{docDate:new Date(),place:'shop',firstReceiptAt:new Date(),product:{id:1,hidden:false,stock:1,wholesaleStock:1,images:[]}}]);
 expect((await arrivalLabels(false,null,true)).get(1)).toBe('new');
 expect((await arrivalLabels(false,7,false)).has(1)).toBe(false);
 expect(db.productArrival.findMany).toHaveBeenCalledTimes(2);
});
it('keeps Angiopharm visible in staff related products without changing customer recommendations',async()=>{
 await relatedIds(1,'similar',false,true);expect(db.product.findMany.mock.calls.at(-1)?.[0].where.AND).toEqual([brandVisibilityWhere(['other'])]);
 await relatedIds(1,'similar',false,false,7);expect(db.product.findMany.mock.calls.at(-1)?.[0].where.AND).toEqual([brandVisibilityWhere(['angiopharm','other'])]);
});
