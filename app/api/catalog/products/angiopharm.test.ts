import { beforeEach, expect, it, vi } from 'vitest';
const state=vi.hoisted(()=>({id:null as number|null,granted:false,staffRole:null as string|null}));
const db=vi.hoisted(()=>({product:{groupBy:vi.fn(async (_query: unknown)=>[])},brand:{findMany:vi.fn(async()=>[])},customer:{findUnique:vi.fn(async()=>({priceType:'wholesale'}))}}));
vi.mock('@/lib/prisma',()=>({prisma:db}));
vi.mock('next/headers',()=>({cookies:async()=>({get:()=>undefined})}));
vi.mock('@/lib/catalogViewer',()=>({catalogViewer:async()=>({customer:state.id?{id:state.id}:null,staff:state.staffRole?{id:9,role:state.staffRole}:null})}));
vi.mock('@/lib/brandVisibility',()=>({ANGIOPHARM_ID:'angiopharm',hiddenBrandIds:async()=>['angiopharm'],angiopharmGranted:async(id:number)=>state.id===id&&state.granted,visibleBrandsWhere:async(id:number,staff=false)=>staff||state.id===id&&state.granted?{}:{NOT:{brandGuid:'angio'}},angiopharmWhere:()=>({brandGuid:'angio'})}));
vi.mock('@/lib/arrivals',()=>({arrivalLabels:async()=>new Map(),withArrivalLabel:(p:unknown)=>p}));
vi.mock('@/lib/campaignSettings',()=>({getCampaign:async()=>({enabled:false})}));
vi.mock('../../team/_auth',()=>({ADMIN_MANAGER:['admin','manager'],requireStaff:async()=>state.staffRole?{ok:true,session:{id:9,role:state.staffRole}}:{ok:false,response:Response.json({error:'Unauthorized'},{status:401})}}));
vi.mock('@/lib/staffScope',()=>({staffSeesCustomer:async()=>true}));
import { GET } from './route';
const call=(query='')=>GET(new Request('https://test.invalid/api/catalog/products?collection=angiopharm&facets=brand'+query));
beforeEach(()=>{vi.clearAllMocks();state.id=null;state.granted=false;state.staffRole=null;});
it('requires a verified session and ignores a submitted customer ID',async()=>{expect((await call('&customerId=7')).status).toBe(401);expect(db.product.groupBy).not.toHaveBeenCalled();});
it('denies ungranted customers and revocation takes effect on the same session',async()=>{state.id=7;expect((await call()).status).toBe(403);state.granted=true;expect((await call()).status).toBe(200);state.granted=false;expect((await call()).status).toBe(403);});
it('enforces brand, photo and wholesale remainder even if filters are disabled',async()=>{state.id=7;state.granted=true;await call('&onlyStock=false');const query=db.product.groupBy.mock.calls.at(-1)?.[0] as any;expect(query.where).toMatchObject({hidden:false,wholesaleStock:{gt:0},images:{some:{path:{not:''}}}});expect(query.where.AND).toContainEqual({brandGuid:'angio'});expect(query.where.AND).toContainEqual({wholesaleStock:{gt:0}});});

it('applies personal permission to the ordinary catalogue and search without an order',async()=>{
 state.id=7;state.granted=true;
 const response=await GET(new Request('https://test.invalid/api/catalog/products?facets=brand&search=Ангиофарм'));
 expect(response.status).toBe(200);
 const query=db.product.groupBy.mock.calls.at(-1)?.[0] as any;
 expect(query.where.AND).not.toContainEqual({NOT:{brandGuid:'angio'}});
 expect(query.where.AND).not.toContainEqual({brandGuid:'angio'});
 state.granted=false;await GET(new Request('https://test.invalid/api/catalog/products?facets=brand&search=Ангиофарм'));
 const closed=db.product.groupBy.mock.calls.at(-1)?.[0] as any;expect(closed.where.AND).toContainEqual({NOT:{brandGuid:'angio'}});
});

it.each(['manager','admin'])('opens ordinary search, brand facets and the Angiopharm collection for every %s',async role=>{
 state.staffRole=role;
 for(const query of ['facets=brand','facets=brand&search=Ангиофарм','facets=brand&brandGuid=angio','facets=brand&collection=angiopharm']){
  const response=await GET(new Request('https://test.invalid/api/catalog/products?'+query));
  expect(response.status).toBe(200);
  expect((db.product.groupBy.mock.calls.at(-1)?.[0] as any).where.AND).not.toContainEqual({NOT:{brandGuid:'angio'}});
 }
 expect(db.customer.findUnique).not.toHaveBeenCalled();
});
it('does not expose Angiopharm through a forged staff flag or picker role',async()=>{
 for(const staffRole of [null,'picker']){
  state.staffRole=staffRole;
  expect((await call('&staff=true&includeHidden=true')).status).toBe(401);
  await GET(new Request('https://test.invalid/api/catalog/products?facets=brand&staff=true'));
  expect((db.product.groupBy.mock.calls.at(-1)?.[0] as any).where.AND).toContainEqual({NOT:{brandGuid:'angio'}});
 }
});
it('retains the selected customer permission when a manager collects an order for that customer',async()=>{
 state.staffRole='manager';state.id=7;
 await GET(new Request('https://test.invalid/api/catalog/products?facets=brand&forCustomer=7'));
 expect((db.product.groupBy.mock.calls.at(-1)?.[0] as any).where.AND).toContainEqual({NOT:{brandGuid:'angio'}});
 state.granted=true;
 await GET(new Request('https://test.invalid/api/catalog/products?facets=brand&forCustomer=7'));
 expect((db.product.groupBy.mock.calls.at(-1)?.[0] as any).where.AND).not.toContainEqual({NOT:{brandGuid:'angio'}});
});
