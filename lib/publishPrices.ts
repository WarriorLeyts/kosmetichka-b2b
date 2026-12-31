import type { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import type { prepareSource } from "@/scripts/campaign-source.js";
import { PROMO_PRICE_TYPES, PROMO_SELECTION_KEY } from "@/scripts/promo-price-import.js";
import { PERFUME_PROMO_SOURCE_KEY } from "@/scripts/perfume-promo-policy.js";

export async function publishPrices(tx: Pick<typeof prisma, "cmsSetting" | "product" | "productPrice">, source: Awaited<ReturnType<typeof prepareSource>>, who: string) {
  const store = async (key: string, data: unknown) => {
    const value = data as Prisma.InputJsonValue;
    await tx.cmsSetting.upsert({ where: { key }, update: { value, updatedBy: who }, create: { key, value, updatedBy: who } });
  };
  const old = await tx.cmsSetting.findMany({where:{key:{in:["promo", PROMO_SELECTION_KEY, PERFUME_PROMO_SOURCE_KEY]}},select:{key:true,value:true}});
  await store("promo_archive:" + crypto.randomUUID(), old);
  await store(PROMO_SELECTION_KEY, source.selection);
  if (source.perfume) await store(PERFUME_PROMO_SOURCE_KEY, source.perfume);
  else await tx.cmsSetting.deleteMany({where:{key:PERFUME_PROMO_SOURCE_KEY}});
  await tx.productPrice.deleteMany({where:{priceType:{in:PROMO_PRICE_TYPES}}});
  await tx.productPrice.createMany({data:source.prices.map(({productGuid,priceType,price})=>({productGuid,priceType,price}))});
  await tx.product.updateMany({where:{universalPromoRetail:true},data:{universalPromoRetail:false}});
  if (source.perfume) await tx.product.updateMany({where:{guid:{in:source.perfume.productGuids}},data:{universalPromoRetail:true}});
}
