import { describe, expect, it } from "vitest";
import pg from "pg";
import { priceImportDatabaseUrl } from "../scripts/price-import-lock.js";

const database = "postgresql://user:password@database.example/app";
const tls = (query: string) => new pg.Client({ connectionString: priceImportDatabaseUrl(`${database}?${query}`) }).ssl;

describe("price import connection TLS policy", () => {
  it("keeps require encrypted while accepting the existing private certificate", () => {
    expect(tls("sslmode=require")).toMatchObject({ rejectUnauthorized: false });
  });
  it("preserves explicit full verification", () => {
    expect(tls("sslmode=verify-full")).not.toHaveProperty("rejectUnauthorized", false);
  });
  it("honors Prisma's explicit strict certificate policy", () => {
    expect(tls("sslmode=require&sslaccept=strict")).not.toHaveProperty("rejectUnauthorized", false);
  });
  it("preserves explicit disabled TLS and absent configuration", () => {
    expect(tls("sslmode=disable")).toBe(false);
    expect(priceImportDatabaseUrl(undefined)).toBeUndefined();
  });
});
