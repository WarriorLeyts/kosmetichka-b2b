import { describe, expect, it } from "vitest";
import { otherLayout, productSearchWhere, searchWords } from "./productSearch";

describe("product search", () => {
  it("splits into words", () => {
    expect(searchWords("  SHIK  тон ")).toEqual(["shik", "тон"]);
  });
  it("every word must match (name, brand, article or barcode)", () => {
    const w = productSearchWhere("shik тон") as { AND: { OR: unknown[] }[] };
    expect(w.AND).toHaveLength(2);
    expect(JSON.stringify(w.AND[0])).toContain('"brand"');
  });
  it("wrong keyboard layout", () => {
    expect(otherLayout("ырш")).toBe("shi");
    expect(otherLayout("nfy")).toBe("тан");
    expect(otherLayout("50ml")).toBeNull();
  });
  it("empty query — no condition", () => {
    expect(productSearchWhere("  ")).toEqual({});
  });
});

it("finds Latin Angiopharm by its Russian name and keeps other search words", () => {
  const where = productSearchWhere("Ангиофарм крем") as { AND: { OR: unknown[] }[] };
  expect(where.AND).toHaveLength(2);
  expect(where.AND[0].OR).toContainEqual({ brand: { name: { contains: "angiopharm", mode: "insensitive" } } });
  expect(where.AND[1].OR).toContainEqual({ name: { contains: "крем", mode: "insensitive" } });
});
it("finds Russian Angiopharm by its Latin name and accepts spaces or hyphens", () => {
  for (const name of ["Angiopharm", "angio pharm", "ANGIO-PHARM"]) {
    const where = productSearchWhere(name) as { AND: { OR: unknown[] }[] };
    expect(where.AND).toHaveLength(1);
    expect(where.AND[0].OR).toContainEqual({ brand: { name: { contains: "ангиофарм", mode: "insensitive" } } });
  }
  expect(searchWords("Ангио фарм крем")).toEqual(["ангиофарм", "крем"]);
});
