import { expect, it, vi } from "vitest";
import { saveCustomerManager } from "./saveCustomerManager";
it('rereads under the customer lock and does not count a manager assigned by another request',async()=>{
 const tx={ $queryRaw:vi.fn(async()=>[]),customer:{findUnique:vi.fn(async()=>({manager:'Concurrent',managerAcquisitionEligible:true,managerAcquiredAt:null})),update:vi.fn(async()=>({}))} };
 await saveCustomerManager(tx as never,1,{manager:'Requested'},'Requested','wholesale');
 expect(tx.customer.update).toHaveBeenCalledWith({where:{id:1},data:{manager:'Requested'}});
 expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.customer.findUnique.mock.invocationCallOrder[0]);
});
it('keeps the first acquired timestamp across a later reassignment',async()=>{
 const first=new Date('2026-12-01T10:00:00Z');
 const tx={ $queryRaw:vi.fn(async()=>[]),customer:{findUnique:vi.fn(async()=>({manager:null,managerAcquisitionEligible:true,managerAcquiredAt:first})),update:vi.fn(async()=>({}))} };
 await saveCustomerManager(tx as never,1,{manager:'Next'},'Next','wholesale');
 expect(tx.customer.update).toHaveBeenCalledWith({where:{id:1},data:{manager:'Next'}});
});
