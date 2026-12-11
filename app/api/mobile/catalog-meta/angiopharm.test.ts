import { beforeEach, expect, it, vi } from 'vitest';
const state=vi.hoisted(()=>({role:null as string|null,customerId:null as number|null,granted:false}));
const db=vi.hoisted(()=>({cmsSetting:{findMany:vi.fn()},customer:{findUnique:vi.fn()},category:{findMany:vi.fn()},brand:{findMany:vi.fn()}}));
vi.mock('@/lib/prisma',()=>({prisma:db}));
vi.mock('next/headers',()=>({cookies:async()=>({get:()=>undefined})}));
vi.mock('@/lib/catalogViewer',()=>({catalogViewer:async()=>({customer:state.customerId?{id:state.customerId}:null,staff:state.role?{id:9,role:state.role}:null})}));
vi.mock('@/lib/catalogSettings',()=>({getCatalogSettings:async()=>({categories:{hidden:[],images:{}},quick:[],quickChips:[]}),orderCategories:(x:unknown)=>x}));
import {GET} from './route';
import {invalidateBrandVisibility} from '@/lib/brandVisibility';
import {invalidateCatalogMeta} from '@/lib/catalogMetaCache';
import {brandVisibilityWhere} from '@/scripts/catalog-visibility.js';
beforeEach(()=>{vi.clearAllMocks();invalidateBrandVisibility();invalidateCatalogMeta();state.role=null;state.customerId=null;state.granted=false;db.cmsSetting.findMany.mockResolvedValue([{key:'catalog:hidden-brand:angiopharm'},{key:'catalog:hidden-brand:other'}]);db.customer.findUnique.mockImplementation(async()=>({angiopharmAccess:state.granted}));db.category.findMany.mockResolvedValue([]);db.brand.findMany.mockResolvedValue([]);});
const call=()=>GET(new Request('https://test.invalid/api/mobile/catalog-meta',{headers:{'X-Kosmetichka-Client':'team'}}));
it.each(['manager','admin'])('includes Angiopharm in %s brand filters while retaining unrelated exclusions',async role=>{
 state.role=role;const response=await call();expect(response.status).toBe(200);
 expect(db.brand.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{products:{some:{hidden:false,AND:[brandVisibilityWhere(['other'])]}}}}));
 expect(db.customer.findUnique).not.toHaveBeenCalled();expect(response.headers.get('Cache-Control')).toBe('private, no-store');
 expect(await response.json()).toMatchObject({viewerScope:'staff:9'});
});
it('never reuses expanded staff filters for a guest or an ungranted customer',async()=>{
 state.role='manager';await call();state.role=null;
 await call();expect(db.brand.findMany.mock.calls.at(-1)?.[0].where.products.some.AND).toEqual([brandVisibilityWhere(['angiopharm','other'])]);
 state.customerId=7;await call();expect(db.brand.findMany.mock.calls.at(-1)?.[0].where.products.some.AND).toEqual([brandVisibilityWhere(['angiopharm','other'])]);
 state.granted=true;const response=await call();expect(db.brand.findMany.mock.calls.at(-1)?.[0].where.products.some.AND).toEqual([brandVisibilityWhere(['other'])]);expect(await response.json()).toMatchObject({viewerScope:'7:angiopharm'});
});
