import { beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), create: vi.fn() }));
vi.mock("../scripts/onec-odata.js", () => ({ odataGet: io.get, odataPatch: io.patch, odataCreate: io.create }));
import { COUNTERPARTY_ACCOUNTS, defaultCounterpartyAccounts, ensureCounterpartyAccounts, createOrderDoc } from "../scripts/onec-orders.js";

const CP = "11111111-1111-1111-1111-111111111111";
const CUSTOM = "99999999-9999-9999-9999-999999999999";
const Z = "00000000-0000-0000-0000-000000000000";
const fields = Object.keys(COUNTERPARTY_ACCOUNTS);
const defaults = Object.fromEntries(fields.map((f, i) => [f, `aaaaaaaa-aaaa-aaaa-aaaa-00000000000${i + 1}`]));
let current: Record<string, unknown> | null;
let chart: { Ref_Key: string; Code: string; DeletionMark: boolean }[];

beforeEach(() => {
  vi.resetAllMocks();
  current = { Ref_Key: CP, ...Object.fromEntries(fields.map(f => [f, Z])) };
  chart = fields.map(f => ({ Ref_Key: defaults[f], Code: ` ${COUNTERPARTY_ACCOUNTS[f as keyof typeof COUNTERPARTY_ACCOUNTS]} `, DeletionMark: false }));
  io.get.mockImplementation(async (entity: string) => entity === "Catalog_Контрагенты" ? (current ? [{ ...current }] : []) : chart);
  io.patch.mockImplementation(async (_entity: string, _ref: string, patch: object) => { Object.assign(current!, patch); return {}; });
});

describe("counterparty accounts are confirmed before exporting orders", () => {
  it("resolves all four standard accounts with whitespace in 1С codes", async () => {
    expect(await defaultCounterpartyAccounts()).toEqual(defaults);
  });
  it("fills all missing fields and reads them back", async () => {
    expect(await ensureCounterpartyAccounts(CP)).toEqual(fields);
    expect(io.patch).toHaveBeenCalledWith("Catalog_Контрагенты", CP, defaults, process.env);
    expect(io.get.mock.calls.filter(([e]) => e === "Catalog_Контрагенты")).toHaveLength(2);
  });
  it("preserves manually filled accounts and patches only empty fields", async () => {
    current = { Ref_Key: CP, ...defaults, [fields[0]]: CUSTOM, [fields[1]]: Z };
    expect(await ensureCounterpartyAccounts(CP)).toEqual([fields[1]]);
    expect(io.patch).toHaveBeenCalledWith("Catalog_Контрагенты", CP, { [fields[1]]: defaults[fields[1]] }, process.env);
    expect(current[fields[0]]).toBe(CUSTOM);
  });
  it("performs no writes or chart lookups for complete accounts", async () => {
    current = { Ref_Key: CP, ...defaults };
    expect(await ensureCounterpartyAccounts(CP)).toEqual([]);
    expect(io.patch).not.toHaveBeenCalled();
    expect(io.get).toHaveBeenCalledTimes(1);
  });
  it.each(["missing", "duplicate", "deleted"])("rejects a %s standard account before any write", async mode => {
    if (mode === "missing") chart.pop();
    if (mode === "duplicate") chart.push({ ...chart[0], Ref_Key: CUSTOM });
    if (mode === "deleted") chart[0].DeletionMark = true;
    await expect(ensureCounterpartyAccounts(CP)).rejects.toThrow("единственный действующий счёт");
    expect(io.patch).not.toHaveBeenCalled();
  });
  it.each(["ignored", "partial", "different"])("rejects a %s PATCH after reading back", async mode => {
    io.patch.mockImplementation(async () => {
      if (mode === "partial") current![fields[0]] = defaults[fields[0]];
      if (mode === "different") Object.assign(current!, defaults, { [fields[0]]: CUSTOM });
      return {};
    });
    await expect(ensureCounterpartyAccounts(CP)).rejects.toThrow("не подтвердила");
  });
  it("propagates a 1С write failure", async () => {
    io.patch.mockRejectedValue(new Error("1С недоступна"));
    await expect(ensureCounterpartyAccounts(CP)).rejects.toThrow("1С недоступна");
  });
  it.each([null, { DeletionMark: true }, { IsFolder: true }])("rejects an unavailable counterparty", async row => {
    current = row;
    await expect(ensureCounterpartyAccounts(CP)).rejects.toThrow("действующий контрагент");
    expect(io.patch).not.toHaveBeenCalled();
  });
  it("rejects an invalid counterparty reference without querying 1С", async () => {
    await expect(ensureCounterpartyAccounts(Z)).rejects.toThrow("Некорректный код");
    expect(io.get).not.toHaveBeenCalled();
  });
  it("never overwrites a malformed nonempty account", async () => {
    current![fields[0]] = "broken";
    await expect(ensureCounterpartyAccounts(CP)).rejects.toThrow("Некорректные счета");
    expect(io.patch).not.toHaveBeenCalled();
  });
  it("does not reuse ledger references from another environment or an earlier read", async () => {
    await defaultCounterpartyAccounts({ ...process.env, ODATA_BASE_URL: "first" });
    chart[0].Ref_Key = CUSTOM;
    expect(await defaultCounterpartyAccounts({ ...process.env, ODATA_BASE_URL: "second" })).toMatchObject({ [fields[0]]: CUSTOM });
  });
  it("never creates an order if its counterparty accounts cannot be confirmed", async () => {
    io.patch.mockResolvedValue({});
    await expect(createOrderDoc({ Контрагент_Key: CP })).rejects.toThrow("не подтвердила");
    expect(io.create).not.toHaveBeenCalled();
  });
  it("creates the document after confirming complete accounts", async () => {
    current = { Ref_Key: CP, ...defaults };
    const body = { Контрагент_Key: CP, Number: "СА-000001" };
    io.create.mockResolvedValue({ Ref_Key: CUSTOM });
    await expect(createOrderDoc(body)).resolves.toEqual({ Ref_Key: CUSTOM });
    expect(io.create).toHaveBeenCalledWith("Document_ЗаказПокупателя", body, process.env);
  });
});
