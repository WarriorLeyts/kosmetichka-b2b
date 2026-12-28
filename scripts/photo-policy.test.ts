import { describe, it, expect } from "vitest";
import { managedPhoto, preserveGallery } from "./photo-policy.js";

const guid = "dce41838-f2d8-11f1-b240-10ffe0cbb38c";
const name = guid.replaceAll("-", "") + "_" + "a".repeat(32) + ".webp";
const imported = { path: "import_files/dc/" + name };
describe("1C gallery ownership", () => {
  it("allows only standard 1C photos with a matching owner", () => {
    expect(managedPhoto(guid, imported)).toBe(true);
    expect(managedPhoto(guid, {path:"import_files/dc/other.webp"})).toBe(false);
    expect(managedPhoto("a".repeat(32), imported)).toBe(false);
  });
  it.each([{path:"uploads/products/" + name}, {original:"original.png"},
    {hash:"abc"}, {variants:[{id:1}]}, {alt:"edited"}, {sortOrder:1}])("preserves mixed galleries %o", fields => {
    const photo = {...imported, ...fields};
    expect(managedPhoto(guid, photo)).toBe(false);
    expect(preserveGallery(guid, [imported, photo])).toBe(true);
  });
  it("prevents stale XML from replacing an OData photo", () => {
    const photo = { path:"onec-main/" + name };
    expect(managedPhoto(guid, photo)).toBe(true);
    expect(preserveGallery(guid, [photo])).toBe(true);
  });
});
