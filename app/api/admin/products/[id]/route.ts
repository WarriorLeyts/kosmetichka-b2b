import { getCampaign } from "@/lib/campaignSettings";
import { promotionalPrice } from "@/lib/pricing";
import { withFlatPrices } from "@/lib/utils";
import { NextRequest } from "next/server";
import { productJson } from "@/lib/productResponse";
import { cookies } from "next/headers";
import { verifyToken } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { warehouseStockByProductId } from "@/lib/warehouseStock";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const cookieStore = await cookies();
  const token = cookieStore.get("admin_token")?.value;
  if (!token) return productJson({ error: "Не авторизован" }, { status: 401 });
  const payload = await verifyToken(token);
  if (!payload?.id || !["admin", "manager"].includes(payload.role as string)) {
    return productJson({ error: "Нет прав" }, { status: 403 });
  }

  const { id } = await params;
  const product = await prisma.product.findUnique({
    where: { id: Number(id) },
    select: {
      id: true,
      name: true,
      barcode: true,
      article: true,
      guid: true,
      stock: true,
      categoryCMega: true,
      brand: { select: { name: true, guid: true, _count: { select: { products: true } } } },
      shortDescription: true, description: true, features: true, usage: true,
      composition: true, country: true, skinType: true, specs: true,
      universalPromoRetail: true,
      images: { select: { id: true, path: true } },
      // read only: prices come from 1C (the staff app shows all four)
      prices: { select: { priceType: true, price: true } },
    },
  });

  if (!product) return productJson({ error: "Не найден" }, { status: 404 });
  // staff only: stock per 1C warehouse (empty when 1C doesn't split the stock)
  const stockByWarehouse = (await warehouseStockByProductId([product.id])).get(product.id) ?? [];
  // every barcode of the product in 1С (the exchange carries one)
  const barcodes = await prisma.productBarcode
    .findMany({ where: { productGuid: product.guid }, select: { barcode: true, unitName: true }, orderBy: { barcode: "asc" } })
    .catch(() => []);
  const campaign = await getCampaign();
  const flat = withFlatPrices(product, campaign);
  const now = Date.now();
  const promoPrices = Object.fromEntries(
    (["retail", "discount", "wholesale", "big_wholesale"] as const)
      .map(type => [type, promotionalPrice(flat, type, now, campaign)])
  );
  return productJson({ product: { ...product, stockByWarehouse, barcodes, promoPrices } });
}
