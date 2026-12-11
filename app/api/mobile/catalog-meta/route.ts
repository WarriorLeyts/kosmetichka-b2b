import { catalogViewer } from "@/lib/catalogViewer";
import { catalogPhotoWhere } from "@/scripts/catalog-visibility.js";
import { cookies } from "next/headers";
import { ANGIOPHARM_ID, angiopharmGranted, hiddenBrandIds } from "@/lib/brandVisibility";
import { brandVisibilityWhere } from "@/scripts/catalog-visibility.js";
import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveImageUrl } from "@/lib/image";
import { getCatalogSettings, orderCategories } from "@/lib/catalogSettings";
import { getCatalogMetaMemo, setCatalogMetaMemo } from "@/lib/catalogMetaCache";

// Categories and brands change only on a 1C import — keep them in memory for 5 minutes
// and let clients cache too (the apps also keep their own copy). The admin panel's catalog settings
// (order / pictures / hidden categories, quick filters) are applied here; saving them drops the memo.

// GET /api/mobile/catalog-meta — categories + brands for the catalog filters, quick filters
export async function GET(request: Request) {
  const { staff: payload, customer } = await catalogViewer(request, await cookies());
  const staff = ["admin", "manager"].includes(String(payload?.role ?? ""));
  const granted = staff || await angiopharmGranted(customer?.id ? Number(customer.id) : null);
  const hidden = await hiddenBrandIds();
  const visibility = brandVisibilityWhere(granted ? hidden.filter(id => id !== ANGIOPHARM_ID) : hidden) as Prisma.ProductWhereInput;
  const viewerScope = customer ? `${customer.id}:${granted ? "angiopharm" : "standard"}` : staff ? `staff:${payload?.id}` : "guest";
  const key = staff ? "staff" : customer ? `customer:${JSON.stringify(visibility)}` : "public";
  let body = getCatalogMetaMemo(key);
  if (!body) {
    const [categories, brands, s] = await Promise.all([
      prisma.category.findMany({ orderBy: { sortOrder: "asc" } }),
      prisma.brand.findMany({ where: { products: { some: { hidden: false, ...catalogPhotoWhere(staff), AND: [visibility] } } }, orderBy: { name: "asc" } }),
      getCatalogSettings(),
    ]);
    const hidden = new Set(s.categories.hidden);
    body = {
      categories: orderCategories(categories, s).map((c) => ({
        ...c,
        ...(hidden.has(c.guid) ? { hidden: true } : {}),
        ...(s.categories.images[c.guid] ? { imageUrl: resolveImageUrl(s.categories.images[c.guid], 320) } : {}),
      })),
      brands,
      quick: s.quick,
      quickChips: s.quickChips,
    };
    setCatalogMetaMemo(body, key);
  }
  return NextResponse.json({ ...(body as object), viewerScope }, {
    headers: {
      "Cache-Control": (staff || customer) ? "private, no-store" : "public, max-age=300, stale-while-revalidate=86400",
      "Vary": "Cookie, X-Kosmetichka-Client",
    },
  });
}
