import { assertCanPurchaseCard, CardAlreadyOrderedError, cardPurchaseErrorDetails } from "@/lib/cardPurchaseState";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";
import { currentCustomerId } from "../../_auth";
import { CARD_PRICE, CARD_PRODUCT_NAME } from "@/lib/cardPurchase";
import { findCardCatalogProduct } from "@/lib/cardCatalog";

export async function GET() {
  const id = await currentCustomerId();
  if (!id) return NextResponse.json({ error: "Нужно войти" }, { status: 401 });
  try {
    const customer = await prisma.customer.findUnique({ where: { id } });
    if (!customer) return NextResponse.json({ error: "Нужно войти" }, { status: 401 });
    await assertCanPurchaseCard(customer);
    const product = await findCardCatalogProduct();
    return NextResponse.json({ product: { id: product.id, name: CARD_PRODUCT_NAME, retailPrice: CARD_PRICE, discountPrice: CARD_PRICE, stock: null, minOrderQty: 1 } });
  } catch (e) { if (e instanceof CardAlreadyOrderedError) return NextResponse.json({ error: e.message, ...cardPurchaseErrorDetails(e) }, { status: 409 }); return NextResponse.json({ error: "Оформление карты пока недоступно. Обратитесь к менеджеру." }, { status: 503 }); }
}
