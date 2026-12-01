import { describe, expect, it } from "vitest";
import { cardCustomers, dashboardRange, managerAcquisitionData, wholesaleCohort } from "./dashboardMetrics";
const at = new Date("2026-12-01T22:30:00Z");
describe("Moscow summary periods", () => {
  it("moves today at Moscow midnight rather than the host timezone", () => {
    expect(dashboardRange("today", at).from?.toISOString()).toBe("2026-12-01T21:00:00.000Z");
    expect(dashboardRange("7d", at).from?.toISOString()).toBe("2026-11-25T21:00:00.000Z");
    expect(dashboardRange("30d", at).from?.toISOString()).toBe("2026-11-02T21:00:00.000Z");
    expect(dashboardRange("all", at).from).toBeNull();
  });
  it("falls back to today for unknown intervals and excludes future records", () => {
    expect(dashboardRange("bad", at)).toMatchObject({ period: "today", createdAt: { lte: at } });
  });
});
describe("unique card customers", () => {
  it("deduplicates customers and separates zero-price gifts from paid cards", () => {
    const line = (id: number, price: number, quantity = 1) => ({ price, total: price * quantity, quantity, order: { customerId: id } });
    expect(cardCustomers([line(1,990),line(1,990),line(2,0),line(2,0),line(3,990),line(4,0,0),line(5,-1)])).toEqual({paidCards:2,freeCards:1});
  });
});
describe("verified new wholesale acquisition", () => {
  it("records a manual first manager assignment only for an eligible wholesaler", () => {
    expect(managerAcquisitionData({manager:null,managerAcquisitionEligible:true},"Manager","wholesale",at)).toEqual({managerAcquiredAt:at});
    for (const customer of [{manager:'Old',managerAcquisitionEligible:true},{manager:null,managerAcquisitionEligible:false},{manager:null},{manager:null,managerAcquisitionEligible:true,managerAcquiredAt:at}]) {
      expect(managerAcquisitionData(customer,"New","wholesale",at)).toEqual({});
    }
    expect(managerAcquisitionData({manager:null,managerAcquisitionEligible:true},"New","retail",at)).toEqual({});
    expect(managerAcquisitionData({manager:null,managerAcquisitionEligible:true},null,"wholesale",at)).toEqual({});
  });
  it("qualifies at the later of first noncancelled wholesale order and assignment, once per customer", () => {
    const early = new Date("2026-11-30T10:00:00Z"), later = new Date("2026-12-01T10:00:00Z");
    expect(wholesaleCohort([{managerAcquiredAt:early,orders:[{createdAt:later}]},{managerAcquiredAt:later,orders:[{createdAt:early}]},{managerAcquiredAt:early,orders:[]},{managerAcquiredAt:null,orders:[{createdAt:later}]}],new Date("2026-12-01T00:00:00Z"),at)).toBe(2);
    expect(wholesaleCohort([{managerAcquiredAt:early,orders:[{createdAt:early}]}],later,at)).toBe(0);
  });
});
