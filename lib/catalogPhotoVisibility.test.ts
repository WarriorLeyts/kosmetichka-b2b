import { describe, expect, it } from "vitest";
import { catalogPhotoWhere, hasCatalogPhoto, hasCatalogPrice, teamVisibility } from "../scripts/catalog-visibility.js";

describe("photo-less nomenclature visibility", () => {
  it("requires a real attached path for customers and does not restrict verified staff", () => {
    expect(catalogPhotoWhere()).toMatchObject({ images: { some: { path: { not: "" } } } });
    expect(catalogPhotoWhere(true)).toEqual({});
    expect(hasCatalogPhoto({ images: [] })).toBe(false);
    expect(hasCatalogPhoto({ images: [{ path: "" }] })).toBe(false);
    expect(hasCatalogPhoto({ images: [{ path: "1c/cream.jpg" }] })).toBe(true);
  });
  it("becomes publicly visible after a photo is attached without changing product or order flags", () => {
    const product = { id: 1, hidden: false, images: [] as { path: string }[] };
    expect(hasCatalogPhoto(product)).toBe(false);
    product.images.push({ path: "1c/new-photo.jpg" });
    expect(hasCatalogPhoto(product)).toBe(true);
    expect(product.hidden).toBe(false);
  });
});

it("keeps Team-only products out of customer searches and cart lookups", () => {
  expect(teamVisibility(false)).toEqual({hidden:false});
  expect(teamVisibility(false,true)).toEqual({hidden:false});
  expect(teamVisibility(true)).toEqual({OR:[{hidden:false},{teamImport:true}]});
});

it("requires a selling price even when photographed and keeps out-of-stock items", () => {
  expect(catalogPhotoWhere()).toMatchObject({prices:{some:{price:{gt:0}}}});
  expect(hasCatalogPrice({stock:0,prices:[{priceType:"retail",price:99}]})).toBe(true);
  for (const prices of [[],[{priceType:"retail",price:0}],[{priceType:"cost",price:50}]])
    expect(hasCatalogPrice({prices})).toBe(false);
});
