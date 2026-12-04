import { beforeEach, expect, it, vi } from 'vitest';
const state=vi.hoisted(()=>({id:null as number|null,granted:false}));
const db=vi.hoisted(()=>({product:{groupBy:vi.fn(async (_query: unknown)=>[])},brand:{findMany:vi.fn(async()=>[])},customer:{findUnique:vi.fn(async()=>({priceType:'wholesale'}))}}));
vi.mock('@/lib/prisma',()=>({prisma:db}));
vi.mock('next/headers',()=>({cookies:async()=>({get:()=>undefined})}));
vi.mock('@/lib/catalogViewer',()=>({catalogViewer:async()=>({customer:state.id?{id:state.id}:null,staff:null})}));
vi.mock('@/lib/brandVisibility',()=>({ANGIOPHARM_ID:'angiopharm',hiddenBrandIds:async()=>['angiopharm'],angiopharmGranted:async(id:number)=>state.id===id&&state.granted,visibleBrandsWhere:async(id:number)=>state.id===id&&state.granted?{}:{NOT:{brandGuid:'angio'}},angiopharmWhere:()=>({brandGuid:'angio'})}));
vi.mock('@/lib/arrivals',()=>({arrivalLabels:async()=>new Map(),withArrivalLabel:(p:unknown)=>p}));
vi.mock('@/lib/campaignSettings',()=>({getCampaign:async()=>({enabled:false})}));
import { GET } from './route';
const call=(query='')=>GET(new Request('https://test.invalid/api/catalog/products?collection=angiopharm&facets=brand'+query));
beforeEach(()=>{vi.clearAllMocks();state.id=null;state.granted=false;});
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
