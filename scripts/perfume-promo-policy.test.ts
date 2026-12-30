import { expect, it, vi } from 'vitest';
import { buildPerfumePromoSource, refreshPerfumePromoFlags, PERFUME_ROOT, ORIGINAL_PERFUME_ROOTS } from './perfume-promo-policy.js';
const date='2026-11-29T15:09:26';
const categories=[{guid:'lux',parentGuid:PERFUME_ROOT},{guid:'original-child',parentGuid:ORIGINAL_PERFUME_ROOTS[0]}];
const products=[{guid:'perfume',categoryGuid:'lux',categoryGuid1C:'lux'},{guid:'cosmetic',categoryGuid:'face'},{guid:'original',categoryGuid:'original-child'},{guid:'disguised-original',categoryGuid:'lux',categoryGuid1C:'original-child'}];
const line=(guid:string,price=429)=>({'Номенклатура_Key':guid,'Характеристика_Key':'00000000-0000-0000-0000-000000000000','ВидЦены_Key':'retail-promo','Цена':price});
const selection={version:1,from:'2026-11-29',through:'2026-11-30',rows:products.map(p=>({productGuid:p.guid,priceType:'promo_retail',price:429,period:date}))};
const doc={Ref_Key:'doc',Number:'НФ-00001580',Date:date,Posted:true,DeletionMark:false,Запасы:products.map(p=>line(p.guid))};
const input={documents:[doc],kinds:[{Ref_Key:'retail-promo',Description:'Акция Розница'}],selection,categories,products};
it('selects perfume from a general December document, excluding cosmetics and originals',()=>expect(buildPerfumePromoSource(input).productGuids).toEqual(['perfume']));
it.each([{Posted:false},{DeletionMark:true},{Date:'2026-11-28T15:09:26'},{Запасы:[line('perfume',499)]},{Запасы:[{...line('perfume'),Характеристика_Key:'variant'}]}])('rejects unsupported/unposted evidence %j',patch=>expect(()=>buildPerfumePromoSource({...input,documents:[{...doc,...patch}]})).toThrow());
it('invalidates flags when the source selection changes',async()=>{const updateMany=vi.fn(async()=>({count:1}));const source=buildPerfumePromoSource(input);const db={cmsSetting:{findUnique:vi.fn().mockResolvedValueOnce({value:source}).mockResolvedValueOnce({value:{...selection,from:'2027-01-01'}})},category:{findMany:async()=>categories},product:{findMany:vi.fn(async()=>[]),updateMany}};await refreshPerfumePromoFlags(db);expect(db.product.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{guid:{in:[]}}}));expect(updateMany).toHaveBeenLastCalledWith({where:{guid:{notIn:[]},universalPromoRetail:true},data:{universalPromoRetail:false}});});

it.each([true, false])("restores only missing approved shared prices while enabled=%s", async enabled => {
  const createMany = vi.fn();
  const existing = { ...products[0], guid: 'existing' };
  const raw = { ...buildPerfumePromoSource(input), productGuids: ['perfume', 'existing', 'original'] };
  const db = {
    cmsSetting: { findUnique: vi.fn().mockResolvedValueOnce({ value: raw })
      .mockResolvedValueOnce({ value: { ...selection, rows: [...selection.rows, { ...selection.rows[0], productGuid: 'existing' }] } })
      .mockResolvedValueOnce({ value: { enabled, pricing: { usePromoPrices: true }, endsAt: '2099-01-01' } }) },
    category: { findMany: async () => categories },
    product: { findMany: async () => [...products, existing], updateMany: async () => ({ count: 0 }) },
    productPrice: { createMany, findMany: async () => [{ productGuid: 'existing' }] },
  };
  await refreshPerfumePromoFlags(db);
  if (!enabled) expect(createMany).not.toHaveBeenCalled();
  else expect(createMany).toHaveBeenCalledWith({
    data: [{ productGuid: 'perfume', priceType: 'promo_retail', price: 429 }], skipDuplicates: true,
  });
});
