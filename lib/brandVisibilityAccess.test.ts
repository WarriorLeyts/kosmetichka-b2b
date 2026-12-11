import { beforeEach, expect, it, vi } from 'vitest';
const db=vi.hoisted(()=>({cmsSetting:{findMany:vi.fn()},customer:{findUnique:vi.fn()},product:{findMany:vi.fn()}}));
vi.mock('@/lib/prisma',()=>({prisma:db}));
import { customerHiddenBrandIds, brandProductExcluded, invalidateBrandVisibility, filterVisibleSnapshots, visibleBrandsWhere } from './brandVisibility';
beforeEach(()=>{vi.clearAllMocks();invalidateBrandVisibility();db.cmsSetting.findMany.mockResolvedValue([{key:'catalog:hidden-brand:angiopharm'},{key:'catalog:hidden-brand:other'}]);db.customer.findUnique.mockResolvedValue({angiopharmAccess:false});});
it('keeps public exclusion for guests and other customers',async()=>{expect(await customerHiddenBrandIds()).toEqual(['angiopharm','other']);expect(db.customer.findUnique).not.toHaveBeenCalled();expect(await brandProductExcluded({name:'Крем Ангиофарм',brandGuid:null},7)).toBe(true);});
it('personal access removes only Angiopharm and revocation is immediate',async()=>{db.customer.findUnique.mockResolvedValueOnce({angiopharmAccess:true});expect(await customerHiddenBrandIds(7)).toEqual(['other']);expect(await customerHiddenBrandIds(7)).toEqual(['angiopharm','other']);});
it('fails closed when the permission database fails',async()=>{db.customer.findUnique.mockRejectedValue(Error('db'));await expect(customerHiddenBrandIds(7)).rejects.toThrow('db');});
it('checks current database identity rather than a forged saved product name',async()=>{db.product.findMany.mockResolvedValue([{id:9}]);expect(await filterVisibleSnapshots([{id:9,name:'ordinary'},{id:2,name:'ordinary'}],7)).toEqual([{id:2,name:'ordinary'}]);expect(db.product.findMany).toHaveBeenCalled();});

it('opens only Angiopharm for verified staff without using a customer permission',async()=>{
 const {brandVisibilityWhere}=await import('../scripts/catalog-visibility.js');
 expect(await visibleBrandsWhere(null,true)).toEqual(brandVisibilityWhere(['other']));
 expect(db.customer.findUnique).not.toHaveBeenCalled();
 expect(await visibleBrandsWhere(7,false)).toEqual(brandVisibilityWhere(['angiopharm','other']));
});
