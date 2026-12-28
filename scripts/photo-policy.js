// Only the standard CommerceML filename for this owner proves 1C provenance.
// Leave mixed galleries, custom ordering, variants and staff metadata intact.
export function managedPhoto(guid, image) {
  const owner = guid?.replaceAll("-", "").toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(owner) || image.original || image.hash || image.alt ||
      image.sortOrder || image.variants?.length) return false;
  if (image.path.startsWith("onec-main/")) return new RegExp("^onec-main/" + owner + "_[a-f0-9]{32}\\.webp$").test(image.path);
  const match = /^import_files\/[0-9a-f]{2}\/([0-9a-f]{32})_([0-9a-f]{32})\.(?:png|jpe?g|webp|gif)$/i.exec(image.path);
  return match?.[1].toLowerCase() === owner;
}

export const gallery = { include: { variants: { select: { id: true }, take: 1 } } };

// An older XML snapshot must never undo a newer main photo from OData.
export function preserveGallery(guid, images) {
  return images.some(i => i.path.startsWith("onec-main/") || !managedPhoto(guid, i));
}
