import { beforeEach, describe, expect, it, vi } from "vitest";
const io = vi.hoisted(() => ({ rows: vi.fn() }));
vi.mock("../scripts/onec-odata.js", () => ({ odataAll: io.rows, odataConfigured: () => true }));
import { canonicalGroupName, defaultGroupRegistry, reconcileGroupRegistry } from "../scripts/onec-groups.js";
import { syncManagerGroups } from "../scripts/onec-manager-renames.js";
const seed = () => defaultGroupRegistry();
const rows = () => seed().folders.filter(f => f.manager || f.ref).map((f,i) => ({ Ref_Key: f.ref || `aaaaaaaa-aaaa-aaaa-aaaa-${String(i).padStart(12,"0")}`, Description:f.name,IsFolder:true,DeletionMark:false }));
beforeEach(() => vi.resetAllMocks());
describe("stable 1C manager folder identities", () => {
 it("follows repeated renames of the same ID and remembers all names, including an old open order", () => {
  const a=rows();a[0].Description="Новое имя";const first=reconcileGroupRegistry(seed(),a);a[0].Description="Следующее имя";const second=reconcileGroupRegistry(first,a);
  expect(canonicalGroupName("Ахтаева Инсана",second)).toBe("Следующее имя");expect(canonicalGroupName("Новое имя",second)).toBe("Следующее имя");expect(second.folders[0].ref).toBe(seed().folders[0].ref);expect(second.folders).toHaveLength(8);
 });
 it("never adds unrelated folders or follows a replacement that reused an old title", () => {
  const a=rows();a[0].Description="Новое имя";a.push({...a[0],Ref_Key:"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",Description:"Ахтаева Инсана"});expect(reconcileGroupRegistry(seed(),a).folders[0].name).toBe("Новое имя");
  a.shift();expect(()=>reconcileGroupRegistry(seed(),a)).toThrow("очистка привязок остановлена");
 });
 it.each(["deleted","missing","empty","not-folder"])("stops destructive cleanup for a %s folder", kind => {
  const a=rows();if(kind==="deleted")a[0].DeletionMark=true;if(kind==="missing")a.shift();if(kind==="empty")a[0].Description=" ";if(kind==="not-folder")a[0].IsFolder=false;
  expect(()=>reconcileGroupRegistry(seed(),a)).toThrow("очистка привязок остановлена");
 });
 it("rejects colliding names, old aliases owned by another folder and the retail account label", () => {
  for(const name of ["Бимарзаева Раяна","Даудова Радима","Розничные клиенты"]){const a=rows();a[0].Description=name;expect(()=>reconcileGroupRegistry(seed(),a)).toThrow("Конфликт");}
 });
});
function memoryDb() {
 const source={registry:null as ReturnType<typeof seed>|null,user:[{id:7,role:"manager",oneCGroup:seed().folders[0].name,name:seed().folders[0].name,login:"unchanged",password:"unchanged"},{id:8,role:"manager",oneCGroup:seed().folders[0].name,name:"Своё имя",login:"custom",password:"unchanged"}],customer:[{id:21,oneCId:"same-1c-id",manager:seed().folders[0].name,managerAcquiredAt:"2026-01-01",managerAcquisitionEligible:false}],oneCCustomer:[{oneCId:"same-1c-id",manager:seed().folders[0].name}]};
 const update=(list:Record<string,unknown>[])=>vi.fn(async({where,data}:{where:Record<string,unknown>,data:object})=>{let count=0;for(const row of list)if(Object.entries(where).every(([k,v])=>v && typeof v === "object" && "in" in v ? (v.in as unknown[]).includes(row[k]) : row[k]===v)){Object.assign(row,data);count++}return{count}});
 // Prisma-shaped in-memory transaction harness used to assert rollback across all tables.
 // eslint-disable-next-line @typescript-eslint/no-explicit-any
 const db:any={user:{updateMany:update(source.user)},customer:{updateMany:update(source.customer)},oneCCustomer:{updateMany:update(source.oneCCustomer)},cmsSetting:{findUnique:vi.fn(async()=>source.registry?{value:structuredClone(source.registry)}:null),upsert:vi.fn(async({create})=>{source.registry??=structuredClone(create.value);return{}}),update:vi.fn(async({data})=>{source.registry=structuredClone(data.value);return{}})},$queryRaw:vi.fn(async()=>[])};
 // eslint-disable-next-line @typescript-eslint/no-explicit-any
 db.$transaction=async(cb:any)=>{const backup=structuredClone(source);try{return await cb(db)}catch(e){Object.assign(source,backup);throw e}};return{source,db};
}
describe("atomic automatic manager label synchronization", () => {
 it("updates linked labels together, preserves IDs/login/password/acquisition history, and is repeatable",async()=>{
  const{source,db}=memoryDb(),a=rows();a[0].Description="Новое имя";io.rows.mockResolvedValue(a);const before=structuredClone(source);
  const result=await syncManagerGroups(db,process.env,true);expect(result.folders[0].name).toBe("Новое имя");expect(source.user.map(u=>u.oneCGroup)).toEqual(["Новое имя","Новое имя"]);expect(source.user.map(u=>u.name)).toEqual(["Новое имя","Своё имя"]);expect(source.customer[0]).toEqual({...before.customer[0],manager:"Новое имя"});expect(source.oneCCustomer[0]).toEqual({...before.oneCCustomer[0],manager:"Новое имя"});expect(source.user.map(u=>[u.id,u.login,u.password])).toEqual(before.user.map(u=>[u.id,u.login,u.password]));
  const after=structuredClone(source);await syncManagerGroups(db,process.env,true);expect(source.user).toEqual(after.user);expect(source.customer).toEqual(after.customer);expect(db.$queryRaw).toHaveBeenCalled();
 });
 it("rolls all labels and registry back if a database write fails midway",async()=>{
  const{source,db}=memoryDb(),before=structuredClone(source),a=rows();a[0].Description="Новое имя";io.rows.mockResolvedValue(a);db.oneCCustomer.updateMany.mockRejectedValue(new Error("write failed"));await expect(syncManagerGroups(db,process.env,true)).rejects.toThrow("write failed");expect(source).toEqual(before);
 });
 it("keeps stored assignments intact during a 1C outage or incomplete folder response",async()=>{
  const{source,db}=memoryDb(),before=structuredClone(source);io.rows.mockRejectedValueOnce(new Error("offline"));await expect(syncManagerGroups(db,process.env,true)).rejects.toThrow("offline");expect(source).toEqual(before);io.rows.mockResolvedValue([]);await expect(syncManagerGroups(db,process.env,true)).rejects.toThrow("очистка привязок остановлена");expect(source).toEqual(before);
 });
 it("coalesces concurrent refreshes and avoids 1C requests while the shared registry is fresh",async()=>{
  const{db}=memoryDb();io.rows.mockResolvedValue(rows());await Promise.all([syncManagerGroups(db),syncManagerGroups(db)]);expect(io.rows).toHaveBeenCalledTimes(1);await syncManagerGroups(db);expect(io.rows).toHaveBeenCalledTimes(1);
 });
});


it("anchors all six managers to fixed IDs and accepts the confirmed former Saida folder name", () => {
 const registry=defaultGroupRegistry();
 expect(registry.folders.filter(f=>f.manager).every(f=>!!f.ref)).toBe(true);
 expect(canonicalGroupName("Сулейманова Сайде",registry)).toBe("Сайханова Милихан");
 expect(registry.folders.find(f=>f.key==="saida")).toMatchObject({name:"Сайханова Милихан",ref:"046aa150-29a6-11f0-a131-1c1b0d0c63d1",manager:true});
});


it("ignores deleted optional legacy admin folders while retaining the fixed group policy", () => {
 const a=rows();a.push({Ref_Key:"cccccccc-cccc-cccc-cccc-cccccccccccc",Description:"Раяна",IsFolder:true,DeletionMark:true});
 const registry=reconcileGroupRegistry(defaultGroupRegistry(),a);
 expect(registry.folders.filter(f=>f.manager)).toHaveLength(6);
 expect(registry.folders.find(f=>f.key==="unassigned-rayana")).toMatchObject({name:"Раяна",ref:null,manager:false});
 expect(registry.folders.find(f=>f.key==="saida")?.name).toBe("Сайханова Милихан");
});
