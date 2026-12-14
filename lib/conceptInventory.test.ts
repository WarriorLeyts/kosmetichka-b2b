import {it,expect} from 'vitest';
import {CONCEPT_GUID,offerTotalStock,wholesaleAvailable,SHOP_WAREHOUSE_GUID} from '../scripts/onec-helpers.js';
it('retains the Concept split without making it orderable on the website',()=>{
 const split=[{guid:CONCEPT_GUID,qty:12},{guid:SHOP_WAREHOUSE_GUID,qty:14},{guid:'stock',qty:4}];
 expect(offerTotalStock({Количество:30},split)).toBe(18);
 expect(wholesaleAvailable(18,split)).toBe(6);
 expect(offerTotalStock({Количество:12},split.slice(0,1))).toBe(0);
 expect(wholesaleAvailable(12,split.slice(0,1),SHOP_WAREHOUSE_GUID,0)).toBe(0);
});
