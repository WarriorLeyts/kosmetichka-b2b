import { beforeEach, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ admin: true }));
vi.mock("@/lib/auth", () => ({ requireAdmin: async () => ({ id: 1 }), requireAdminRole: async () => auth.admin ? ({ id: 1 }) : null }));
vi.mock("@/lib/onecManagerGroups", () => ({ resolveCustomerGroup: async (name: string) => name === "Бимарзаева Раяна" ? ({name,ref:"48ed83b3-1ce0-11ef-9395-0008caad2348"}) : null }));
vi.mock("@/lib/onecCustomers", () => ({ CUSTOMER_GROUPS: ["Бимарзаева Раяна"], odataReady: () => true }));
const io = vi.hoisted(() => ({ assignCounterparty: vi.fn(), kickOrderTo1C: vi.fn() }));
vi.mock("@/scripts/onec-counterparty.js", () => ({ assignCounterparty: io.assignCounterparty }));
vi.mock("@/lib/onecOrders", () => ({ kickOrderTo1C: io.kickOrderTo1C }));
const db = vi.hoisted(() => ({ $queryRaw: vi.fn(async () => []), $transaction: vi.fn(), customer: { findUnique: vi.fn(), update: vi.fn(async () => ({})) }, order: { findMany: vi.fn(async () => [{ id: 7 }]) } }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
import { PUT } from "./route";
const call = (body: object) => PUT(new Request("https://x/api/admin/customers/5", { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id: "5" }) });
beforeEach(() => { auth.admin = true; vi.resetAllMocks(); db.$transaction.mockImplementation(async (cb) => cb(db)); db.customer.findUnique.mockResolvedValue({ id: 5, phone: "89991234567", priceType: "wholesale", manager: "Бимарзаева Раяна", oneCId: null }); io.assignCounterparty.mockResolvedValue({ ref: "11111111-1111-1111-1111-111111111111" }); db.order.findMany.mockResolvedValue([{ id: 7 }]); });
it("repairs an assigned manager with no ID and saves both fields after 1C succeeds", async () => {
 expect((await call({ manager: "Бимарзаева Раяна", oneCId: "" })).status).toBe(200);
 expect(db.customer.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ manager: "Бимарзаева Раяна", oneCId: "11111111-1111-1111-1111-111111111111" }) }));
 expect(io.kickOrderTo1C).toHaveBeenCalledWith(7);
});
it("does not save any partial profile or retry orders when 1C rejects the assignment", async () => {
 io.assignCounterparty.mockRejectedValue(new Error("Several matching counterparties"));
 expect((await call({ name: "Changed", manager: "Бимарзаева Раяна" })).status).toBe(400);
 expect(db.customer.update).not.toHaveBeenCalled(); expect(io.kickOrderTo1C).not.toHaveBeenCalled();
});
it("cannot erase the ID while keeping a manager", async () => {
 db.customer.findUnique.mockResolvedValue({ id: 5, priceType: "wholesale", manager: "Бимарзаева Раяна", oneCId: "existing" });
 expect((await call({ oneCId: "" })).status).toBe(409); expect(db.customer.update).not.toHaveBeenCalled();
});
it("an ordinary edit of an already bound profile does not need 1C connectivity", async () => {
 db.customer.findUnique.mockResolvedValue({ id: 5, priceType: "wholesale", manager: "Бимарзаева Раяна", oneCId: "existing" });
 expect((await call({ address: "New address" })).status).toBe(200); expect(io.assignCounterparty).not.toHaveBeenCalled();
});

it("only the administrator can enable franchise pricing", async () => {
  expect((await call({ priceType: "franchise" })).status).toBe(200);
  expect(db.customer.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ priceType: "franchise" }) }));
});
it("a manager cannot enable franchise pricing or edit a profile through a direct request", async () => {
  auth.admin = false;
  expect((await call({ priceType: "franchise" })).status).toBe(403);
  expect(db.customer.update).not.toHaveBeenCalled();
});

it("records the first successful manager assignment for an eligible wholesaler", async () => {
 db.customer.findUnique.mockResolvedValue({ id:5,priceType:'wholesale',manager:null,oneCId:null,managerAcquisitionEligible:true,managerAcquiredAt:null });
 expect((await call({manager:'Бимарзаева Раяна'})).status).toBe(200);
 expect(db.customer.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({managerAcquiredAt:expect.any(Date)})}));
});
it("does not turn a repaired or previously known manager into new wholesale acquisition", async () => {
 db.customer.findUnique.mockResolvedValue({id:5,priceType:'wholesale',manager:'Бимарзаева Раяна',oneCId:null,managerAcquisitionEligible:false});
 expect((await call({manager:'Бимарзаева Раяна'})).status).toBe(200);
 expect(db.customer.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.not.objectContaining({managerAcquiredAt:expect.anything()})}));
});
it("ignores a forged acquisition timestamp supplied with an ordinary profile edit", async () => {
 expect((await call({address:'New',managerAcquiredAt:'2000-01-01'})).status).toBe(200);
 expect(db.customer.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.not.objectContaining({managerAcquiredAt:expect.anything()})}));
});

it.each(["wholesale","big_wholesale"])("staff switching %s to retail uses a single transfer", async priceType => {
  db.customer.findUnique.mockResolvedValue({id:5,priceType});
  const transferToRetail = vi.fn();
  vi.doMock("@/lib/retailTransfer", () => ({transferToRetail, TransferConflict: class extends Error {}}));
  try {
    expect((await call({priceType:"retail"})).status).toBe(200);
    expect(transferToRetail).toHaveBeenCalledTimes(1);
    expect(db.customer.update).not.toHaveBeenCalled();
    db.customer.findUnique.mockResolvedValue({id:5,priceType:"retail"});
    expect((await call({priceType:"retail"})).status).toBe(200);
    expect(transferToRetail).toHaveBeenCalledTimes(1);
  } finally { vi.doUnmock("@/lib/retailTransfer"); }
});

it.each(["retail","discount"])("staff switching %s to wholesale reprices once with the assigned manager", async priceType => {
  db.customer.findUnique.mockResolvedValue({ id:5, phone:"89991234567", priceType, manager:null, oneCId:null });
  const transferToWholesale = vi.fn();
  vi.doMock("@/lib/wholesaleTransfer", () => ({ transferToWholesale }));
  try {
    expect((await call({ priceType:"wholesale", manager:"Бимарзаева Раяна" })).status).toBe(200);
    expect(transferToWholesale).toHaveBeenCalledWith(expect.objectContaining({id:5}),expect.objectContaining({ manager:"Бимарзаева Раяна", oneCId:"11111111-1111-1111-1111-111111111111" }),"wholesale");
    expect(db.customer.update).not.toHaveBeenCalled();
    expect(io.kickOrderTo1C).toHaveBeenCalledWith(7);
  } finally { vi.doUnmock("@/lib/wholesaleTransfer"); }
});
