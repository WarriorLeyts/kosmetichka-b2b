import { beforeEach, describe, expect, it, vi } from "vitest";
const io = vi.hoisted(() => ({ odataGet: vi.fn(), odataAll: vi.fn(), odataCreate: vi.fn(), odataPatch: vi.fn() }));
vi.mock("../scripts/onec-odata.js", () => io);
import { findCounterparty, findCardCounterparty, clearCounterpartyPhoneCache, findPhoneCounterparty, phoneCounterpartyRefs } from "../scripts/onec-orders.js";
const OWNER = "11111111-1111-1111-1111-111111111111";
const SECOND = "22222222-2222-2222-2222-222222222222";
beforeEach(() => { vi.clearAllMocks(); clearCounterpartyPhoneCache(); io.odataAll.mockResolvedValue([]); });
describe("1С counterparty selected by linked card", () => {
  it("resolves the active card's owner without relying on the account phone", async () => {
    io.odataGet.mockImplementation(async (entity: string, p: { $filter?: string }) => {
      if (entity === "Catalog_ДисконтныеКарты") return [{ ВладелецКарты_Key: OWNER, DeletionMark: false }];
      if (p.$filter?.includes("Ref_Key")) return [{ Ref_Key: OWNER, DeletionMark: false, IsFolder: false }];
      return [];
    });
    expect(await findCounterparty(null, "89990000000", process.env, "900123")).toBe(OWNER);
    expect(io.odataGet.mock.calls.some(([, p]) => p.$filter?.includes("НомерТелефонаДляПоиска"))).toBe(false);
    expect(io.odataCreate).not.toHaveBeenCalled();
  });
  it("does not choose between two active owners of the same card number", async () => {
    io.odataGet.mockImplementation(async (entity: string) => entity === "Catalog_ДисконтныеКарты"
      ? [OWNER, SECOND].map((id) => ({ ВладелецКарты_Key: id, DeletionMark: false }))
      : [OWNER, SECOND].map((id) => ({ Ref_Key: id, DeletionMark: false, IsFolder: false })));
    expect(await findCardCounterparty("900123", process.env)).toBeNull();
  });
  it("does not use a deleted card, a deleted owner or an owner folder", async () => {
    io.odataGet.mockResolvedValueOnce([{ ВладелецКарты_Key: OWNER, DeletionMark: true }]);
    expect(await findCardCounterparty("900123", process.env)).toBeNull();
    for (const flags of [{ DeletionMark: true, IsFolder: false }, { DeletionMark: false, IsFolder: true }]) {
      io.odataGet.mockResolvedValueOnce([{ ВладелецКарты_Key: OWNER, DeletionMark: false }]).mockResolvedValueOnce([{ Ref_Key: OWNER, ...flags }]);
      expect(await findCardCounterparty("900123", process.env)).toBeNull();
    }
  });
  it("keeps a staff-assigned valid counterparty id as the first choice", async () => {
    io.odataGet.mockResolvedValue([{ Ref_Key: SECOND, DeletionMark: false }]);
    expect(await findCounterparty(SECOND, "89990000000", process.env, "900123")).toBe(SECOND);
    expect(io.odataGet).toHaveBeenCalledTimes(1);
  });
});

describe("normalised profile phone fallback", () => {
  it("finds the exact current phone in the full name when the search field contains an invalid and an old number", async () => {
    io.odataAll.mockResolvedValue([{ Ref_Key: OWNER, Покупатель: true, НомерТелефонаДляПоиска: "899933344455, 89991110022", НаименованиеПолное: "Тестовый Клиент 89991110022 (89992220033) Город, павильон 7" }]);
    expect(await findPhoneCounterparty("89992220033", process.env)).toBe(OWNER);
    expect(await findPhoneCounterparty("89993334445", process.env)).toBeNull();
  });
  it.each(["89286481222", "+7 (928) 648-12-22", "79286481222", "928-648-12-22"])("matches %s against a formatted number in 1С", async (phone) => {
    io.odataGet.mockResolvedValue([]);
    io.odataAll.mockResolvedValue([{ Ref_Key: OWNER, Покупатель: true, DeletionMark: false, IsFolder: false, НомерТелефонаДляПоиска: "+7 (928) 648-12-22" }]);
    expect(await findCounterparty(null, phone, process.env, "unknown-card")).toBe(OWNER);
  });
  it("does not choose one of two counterparties with equivalent formatted phones", async () => {
    io.odataAll.mockResolvedValue([OWNER, SECOND].map((Ref_Key) => ({ Ref_Key, Покупатель: true, НомерТелефонаДляПоиска: "89286481222" })));
    expect(await findPhoneCounterparty("+7 928 648-12-22", process.env)).toBeNull();
  });
  it("does not treat a 1С outage as an absent personal counterparty", async () => {
    io.odataAll.mockRejectedValue(new Error("1С unavailable"));
    await expect(findPhoneCounterparty("89286481222", process.env)).rejects.toThrow("1С unavailable");
  });
  it.each([false, true])("finds the buyer regardless of supplier row order, while retaining all identities for assignment checks (%s)", async reverse => {
    const rows = [{ Ref_Key: OWNER, Покупатель: true, НомерТелефонаДляПоиска: "+7 (928) 648-12-22" }, { Ref_Key: SECOND, Покупатель: false, Поставщик: true, НомерТелефонаДляПоиска: "89286481222" }];
    io.odataAll.mockResolvedValue(reverse ? rows.reverse() : rows);
    expect(await findPhoneCounterparty("89286481222")).toBe(OWNER);
    expect(new Set(await phoneCounterpartyRefs("89286481222"))).toEqual(new Set([OWNER, SECOND]));
    expect(io.odataAll).toHaveBeenCalledTimes(1);
    expect(io.odataAll.mock.calls[0][1].$select.split(",")).toContain("Покупатель");
  });
  it.each([false, undefined])("never automatically selects a supplier without a buyer flag (%s)", async buyer => {
    io.odataAll.mockResolvedValue([{ Ref_Key: SECOND, Покупатель: buyer, Поставщик: true, НомерТелефонаДляПоиска: "89286481222" }]);
    expect(await findPhoneCounterparty("89286481222")).toBeNull();
  });
  it("accepts a counterparty that is both buyer and supplier", async () => {
    io.odataAll.mockResolvedValue([{ Ref_Key: OWNER, Покупатель: true, Поставщик: true, НомерТелефонаДляПоиска: "89286481222" }]);
    expect(await findPhoneCounterparty("89286481222")).toBe(OWNER);
  });
  it("still refuses two buyers even when a supplier has the same phone too", async () => {
    io.odataAll.mockResolvedValue([OWNER, SECOND].map(Ref_Key => ({ Ref_Key, Покупатель: true, НомерТелефонаДляПоиска: "89286481222" })).concat([{ Ref_Key: "33333333-3333-3333-3333-333333333333", Покупатель: false, НомерТелефонаДляПоиска: "89286481222" }]));
    expect(await findPhoneCounterparty("89286481222")).toBeNull();
  });
});
