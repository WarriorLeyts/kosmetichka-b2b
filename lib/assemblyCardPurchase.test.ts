import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const policy = vi.hoisted(() => ({ value: null as import("./campaign").Campaign | null }));
import {LEGACY_CAMPAIGN} from "./campaign";
const db=vi.hoisted(()=>({order:{findFirst:vi.fn(),findUnique:vi.fn(),updateMany:vi.fn()},customer:{findUnique:vi.fn(),update:vi.fn()},product:{findMany:vi.fn()},orderItem:{findMany:vi.fn(),update:vi.fn(),create:vi.fn()},maxmaTask:{create:vi.fn(),findFirst:vi.fn()},adminAuditLog:{create:vi.fn()},orderMessage:{create:vi.fn()},$queryRaw:vi.fn(),$transaction:vi.fn()}));
const io=vi.hoisted(()=>({catalog:vi.fn(),calc:vi.fn(),run:vi.fn(),log:vi.fn()}));
vi.mock("./prisma",()=>({prisma:db}));vi.mock("./cardCatalog",()=>({findCardCatalogProduct:io.catalog}));vi.mock("./campaignSettings",()=>({getCampaign:async()=>policy.value ?? LEGACY_CAMPAIGN}));vi.mock("./maxma",async orig=>({...await orig<typeof import("./maxma")>(),maxmaConfigured:()=>true,calcLoyalty:io.calc}));vi.mock("./maxmaQueue",()=>({runOrderMaxmaTasks:io.run}));vi.mock("./orderChanges",()=>({logOrderChanges:io.log}));
import {purchaseAssemblyCard} from "./assemblyCardPurchase";
const customer={id:9,priceType:"retail",phone:"89990000000",loyaltyCard:null,maxmaDiscount:false,loyaltyAutoLinkDisabled:true};
const items=[{id:11,productId:1,productName:"Крем",quantity:10,price:1000,total:10000}];
const order={id:7,status:"assembly",updatedAt:new Date(),priceType:"retail",priceTier:"retail",customerId:9,customer,items,total:10000,promoCode:null,bonusesApplied:0,bonusesCollected:0,oneCExportedAt:null,oneCSendingAt:null,oneCRef:null,oneCStockRef:null,comment:"Позвонить"};
const registration={fullName:"Иванова Анна Петровна",birthDate:"03.02.1995"};const staff={id:1,login:"manager"};
beforeEach(()=>{policy.value=null;vi.resetAllMocks();db.order.findFirst.mockResolvedValue(null);io.run.mockResolvedValue({});db.order.findUnique.mockResolvedValue(order);db.customer.findUnique.mockResolvedValue(customer);db.product.findMany.mockResolvedValue([{id:1,guid:"real-product",prices:[{priceType:"retail",price:1000},{priceType:"discount",price:800}]}]);db.$transaction.mockImplementation(async fn=>fn(db));db.order.updateMany.mockResolvedValue({count:1});db.orderItem.findMany.mockResolvedValue(items);io.catalog.mockResolvedValue({id:99,guid:"real-card-guid",name:"Карта Косметичка"});});
describe("paid card added during assembly",()=>{
 it("adds the real service item for 990, reprices every unit and commits an audit without issuing/linking a card",async()=>{const result=await purchaseAssemblyCard(7,registration,staff);expect(result).toMatchObject({previousTotal:10000,total:8990,cardPrice:990});expect(db.orderItem.update).toHaveBeenCalledWith({where:{id:11},data:{price:800,total:8000,discount:0,bonusDiscount:0}});expect(db.orderItem.create).toHaveBeenCalledWith({data:{orderId:7,productId:99,productName:"Карта Косметичка",quantity:1,price:990,total:990}});expect(db.order.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({status:'assembly',updatedAt:order.updatedAt}),data:expect.objectContaining({total:8990,priceTier:'discount',customerConfirmed:false,comment:expect.stringContaining(registration.fullName)})}));expect(db.customer.update).toHaveBeenCalledWith({where:{id:9},data:{loyaltyAutoLinkDisabled:false}});expect(io.calc).not.toHaveBeenCalled();expect(db.adminAuditLog.create).toHaveBeenCalled();});
 it.each(['payment','exported','cancelled','pending'])('does not change a %s order',async status=>{db.order.findUnique.mockResolvedValue({...order,status});await expect(purchaseAssemblyCard(7,registration,staff)).rejects.toMatchObject({status:409});expect(db.$transaction).not.toHaveBeenCalled()});
 it("does not add a duplicate on a repeated request",async()=>{db.order.findUnique.mockResolvedValue({...order,items:[...items,{id:12,productId:99,productName:'Карта Косметичка'}]});await expect(purchaseAssemblyCard(7,registration,staff)).rejects.toMatchObject({status:409});expect(db.orderItem.create).not.toHaveBeenCalled()});
 it.each([{fullName:'Я',birthDate:'03.02.1995'},{fullName:'Тест Тестов',birthDate:'31.02.1995'}])('rejects invalid owner details %j',async reg=>{await expect(purchaseAssemblyCard(7,reg,staff)).rejects.toThrow();expect(db.$transaction).not.toHaveBeenCalled()});
 it("does not sell a second discount card to an existing discount owner",async()=>{db.order.findUnique.mockResolvedValue({...order,customer:{...customer,loyaltyCard:'123',maxmaDiscount:true}});await expect(purchaseAssemblyCard(7,registration,staff)).rejects.toMatchObject({status:409});expect(db.$transaction).not.toHaveBeenCalled()});
 it("keeps the entire order unchanged when promo recalculation fails",async()=>{db.order.findUnique.mockResolvedValue({...order,promoCode:'SALE'});io.calc.mockRejectedValue(new Error('MAXMA offline'));await expect(purchaseAssemblyCard(7,registration,staff)).rejects.toMatchObject({status:502});expect(db.$transaction).not.toHaveBeenCalled();expect(db.orderItem.create).not.toHaveBeenCalled()});
 it("preserves the original bonus hold while adding the paid card", async () => {
   const linked = { ...customer, loyaltyCard: "123" };
   db.order.findUnique.mockResolvedValue({ ...order, customer: linked, bonusesApplied: 20, bonusSpendLimit: 80 });
   db.customer.findUnique.mockResolvedValue(linked);
   io.calc.mockResolvedValue({ promo: null, bonuses: { applied: 80, collected: 0 }, bonusLines: [80] });
   expect(await purchaseAssemblyCard(7, registration, staff)).toMatchObject({ total: 8910 });
   expect(io.calc).toHaveBeenCalledWith(expect.objectContaining({ reservationOrderId: 7, applyBonuses: 80 }));
 });
 it("excludes the paid card from MAXMA discounts and persists the sync task with the new total",async()=>{db.order.findUnique.mockResolvedValue({...order,promoCode:'SALE'});io.calc.mockResolvedValue({promo:{applied:true,discount:100,lines:[100]},bonuses:null,bonusLines:[0]});expect(await purchaseAssemblyCard(7,registration,staff)).toMatchObject({total:8890});expect(io.calc.mock.calls[0][0].lines).toHaveLength(1);expect(io.calc.mock.calls[0][0].lines[0].sku).toBe('real-product');expect(db.maxmaTask.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({orderId:7,action:'set'})}));});
 it("aborts if the order changed during calculation",async()=>{db.order.updateMany.mockResolvedValue({count:0});await expect(purchaseAssemblyCard(7,registration,staff)).rejects.toMatchObject({status:409});expect(db.orderItem.create).not.toHaveBeenCalled()});
 it("aborts if the customer's card changed during calculation",async()=>{db.customer.findUnique.mockResolvedValue({...customer,loyaltyCard:'changed'});await expect(purchaseAssemblyCard(7,registration,staff)).rejects.toMatchObject({status:409});expect(db.order.updateMany).not.toHaveBeenCalled()});
});

afterEach(() => vi.restoreAllMocks());
describe("December card at assembly", () => {
 beforeEach(() => {
   policy.value = { ...LEGACY_CAMPAIGN, startsAt: "2026-12-01T00:00:00+03:00", endsAt: "2027-01-01T00:00:00+03:00", freeCardMin: 3990 };
   vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-01T12:00:00+03:00"));
 });
 it("adds a real zero-priced SKU and discounts goods, keeping profile issuance for the cashier", async () => {
   expect(await purchaseAssemblyCard(7, { ...registration, free: true }, staff)).toMatchObject({ total: 8000, cardPrice: 0 });
   expect(db.orderItem.create).toHaveBeenCalledWith({ data: { orderId: 7, productId: 99, productName: "Карта Косметичка", quantity: 1, price: 0, total: 0 } });
   expect(db.customer.update).toHaveBeenCalledWith({ where: { id: 9 }, data: { loyaltyAutoLinkDisabled: false } });
 });
 it("does not charge a manager's zero-price offer after expiry", async () => {
   vi.spyOn(Date, "now").mockReturnValue(Date.parse("2027-01-01T00:00:00+03:00"));
   await expect(purchaseAssemblyCard(7, { ...registration, free: true }, staff)).rejects.toMatchObject({ status: 409 });
   expect(db.$transaction).not.toHaveBeenCalled(); expect(db.orderItem.create).not.toHaveBeenCalled();
 });
});

it("does not let a manager add a card while another order already contains one", async () => {
 db.order.findFirst.mockResolvedValue({id:6});
 await expect(purchaseAssemblyCard(7, registration, staff)).rejects.toMatchObject({code:"card_already_ordered",cardPurchaseOrderId:6});
 expect(db.$transaction).not.toHaveBeenCalled(); expect(db.orderItem.create).not.toHaveBeenCalled();
});
it("rechecks another order's card after locking the customer's row", async () => {
 db.order.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({id:6});
 await expect(purchaseAssemblyCard(7, registration, staff)).rejects.toMatchObject({code:"card_already_ordered"});
 expect(db.$queryRaw).toHaveBeenCalled(); expect(db.orderItem.create).not.toHaveBeenCalled();
});
