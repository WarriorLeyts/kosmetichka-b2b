import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ locked: true, client: { connect: vi.fn(), query: vi.fn(), end: vi.fn() } }));
vi.mock("pg", () => ({ default: { Client: vi.fn(function () { return m.client; }) } }));
import { withPriceImportLock } from "../scripts/price-import-lock.js";
beforeEach(() => { vi.clearAllMocks(); m.locked = true; m.client.query.mockImplementation(async (sql: string) => sql.includes("pg_try_advisory_lock") ? { rows: [{ locked: m.locked }] } : { rows: [] }); });
it("admin save takes the same lock as the 1C price import and releases it after success", async () => {
  const work = vi.fn(async () => "saved");
  expect(await withPriceImportLock(work, { NODE_ENV: "test" }, { wait: false })).toBe("saved");
  expect(m.client.query.mock.calls.map(([sql]) => sql)).toEqual(["SELECT pg_try_advisory_lock(811202603) AS locked", "SELECT pg_advisory_unlock(811202603)"]);
  expect(m.client.end).toHaveBeenCalled();
});
it("refuses an occupied import lock before changing settings", async () => {
  m.locked = false; const work = vi.fn();
  await expect(withPriceImportLock(work, { NODE_ENV: "test" }, { wait: false })).rejects.toMatchObject({ code: "PRICE_IMPORT_BUSY" });
  expect(work).not.toHaveBeenCalled(); expect(m.client.end).toHaveBeenCalled();
});
it("releases the acquired lock and connection on rollback", async () => {
  await expect(withPriceImportLock(async () => { throw new Error("rollback"); }, { NODE_ENV: "test" }, { wait: false })).rejects.toThrow("rollback");
  expect(m.client.query).toHaveBeenLastCalledWith("SELECT pg_advisory_unlock(811202603)"); expect(m.client.end).toHaveBeenCalled();
});
it("normal 1C imports retain the blocking lock", async () => {
  await withPriceImportLock(async () => {}, { NODE_ENV: "test" });
  expect(m.client.query).toHaveBeenNthCalledWith(1, "SELECT pg_advisory_lock(811202603)");
});
