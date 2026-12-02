import { prisma } from "@/lib/prisma";
import { productJson } from "@/lib/productResponse";
import { categoryCPresentation } from "@/lib/categoryCSettings";
import { ADMIN_MANAGER, requireStaff } from "../_auth";
import { productImageUrl } from "../_shared";

/** Internal collection; customer catalogue visibility remains independent of this classification. */
export async function GET() {
  const auth = await requireStaff(ADMIN_MANAGER);
  if (!auth.ok) return auth.response;
  const config = await categoryCPresentation();
  if (!config.visible) return productJson({ config, total: 0, items: [] });
  const products = await prisma.product.findMany({
    where: { categoryCMegaRef: { in: config.valueRefs } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: {
      id: true, name: true, barcode: true, article: true, categoryCMega: true, wholesaleStock: true,
      brand: { select: { name: true } }, barcodes: { select: { barcode: true } },
      images: { take: 1, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: { path: true } },
      prices: { where: { priceType: "retail" }, select: { price: true } },
    },
  });
  return productJson({ config, total: products.length, items: products.map(p => ({
    id: p.id, name: p.name, categoryCMega: p.categoryCMega ?? "Декабрь", stock: p.wholesaleStock,
    imageUrl: productImageUrl(p.images[0]?.path ?? null), retailPrice: p.prices[0]?.price ?? null,
    brand: p.brand?.name ?? null, article: p.article, barcodes: [p.barcode, ...p.barcodes.map(b => b.barcode)].filter(Boolean),
  })) });
}
