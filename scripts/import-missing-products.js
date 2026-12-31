// Add only missing stock items to Team. No update/upsert of existing cards.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { odataGet, odataAll } from "./onec-odata.js";
import { fetchAllBarcodes, unitNames } from "./onec-barcodes.js";
import { withPriceImportLock } from "./price-import-lock.js";
import { planPriceImport, PROMO_SELECTION_KEY, readPromoPriceSelection } from "./promo-price-import.js";
import { activeItem, sellingPrices } from "./missing-products.js";
import { wholesaleAvailable, CONCEPT_GUID } from "./onec-helpers.js";
import { shopReserve, originalPerfumeCategories } from "./wholesale-stock-policy.js";
import { loadCategoryCSettings } from "./category-c-settings.js";
import { readStockReport } from "./onec-missing-stock.js";

const db = new PrismaClient();
const apply = process.argv.includes("--apply");
async function run() {
  const all = await odataAll("Catalog_Номенклатура", {
    $filter:"IsFolder eq false and DeletionMark eq false",
    $select:"Ref_Key,Code,Description,Parent_Key,ТипНоменклатуры,Недействителен,ИсключитьИзПрайсЛистов,DeletionMark,IsFolder,ФайлКартинки_Key",
  });
  const existing = await db.product.findMany({select:{guid:true,article:true}});
  const known = new Set(existing.map(p=>p.guid));
  // Mirror the production private catalogue guard before fetching prices and images.
  const [guard] = await db.$queryRaw`SELECT to_regclass('"ConceptPrivateProduct"') IS NOT NULL AS enabled`;
  if (guard.enabled) {
    const privateItems = await db.$queryRaw`SELECT guid FROM "ConceptPrivateProduct"`;
    for (const item of privateItems) known.add(item.guid);
  }
  const articles = new Set(existing.map(p=>p.article));
  const missing = all.filter(r=>activeItem(r,known) && !articles.has(r.Code));
  console.log("SCAN",all.length,existing.length,missing.length);
  if (!missing.length) return;
  const ids = new Set(missing.map(r=>r.Ref_Key));
  const types = new Map((await odataGet("Catalog_ВидыЦен",{
    $filter:"DeletionMark eq false",$select:"Ref_Key,Description",
  })).map(t=>[t.Ref_Key,t.Description]));
  const priceRows = new Map();
  const prices = await odataGet("InformationRegister_ЦеныНоменклатуры/SliceLast()", {
    $select:"ВидЦен_Key,Номенклатура_Key,Цена,Актуальность,Характеристика_Key",$top:200000,
  });
  if (!prices.length || prices.length >= 200000) throw Error("Incomplete price report");
  for (const row of prices) {
    const guid = row.Номенклатура_Key;
    if (!ids.has(guid)) continue;
    if (!priceRows.has(guid)) priceRows.set(guid,[]);
    priceRows.get(guid).push(row);
  }
  const codes = new Map();
  const bars = (await fetchAllBarcodes()).filter(b=>ids.has(b.productGuid));
  const units = await unitNames(bars.map(b=>b.unitRef));
  for (const {productGuid,barcode,unitRef} of bars) {
    if (!codes.has(productGuid)) codes.set(productGuid,[]);
    codes.get(productGuid).push({barcode,unitRef,unitName:units.get(unitRef)??null});
  }
  const stockMap = await readStockReport();
  const categories = await db.category.findMany({select:{guid:true,name:true,parentGuid:true}});
  const cats = new Set(categories.map(c=>c.guid));
  const originals = originalPerfumeCategories(categories);
  const policy = await loadCategoryCSettings(db);
  // Newly discovered GUIDs can predate today's XML delta. Use the same
  // verified 1C campaign snapshot as the regular price importer on creation.
  const createMissing = async () => {
    const selection = readPromoPriceSelection((await db.cmsSetting.findUnique({ where: { key: PROMO_SELECTION_KEY } }))?.value) ?? new Map();
    const counts = {eligible:0,withRetail:0,withPhoto:0,withBarcode:0,stocked:0,created:0};
    for (const r of missing) {
      const guid = r.Ref_Key;
      const incoming = sellingPrices(priceRows.get(guid)??[],types);
      const prices = planPriceImport([], incoming, { selection, productGuid: guid }).upserts;
      if (prices.some(p=>p.priceType==="retail")) counts.withRetail++;
      const barcodes = codes.get(guid)??[];
      const split = stockMap.get(guid)??[];
      const stock = split.reduce((s,w)=>s+(w.guid===CONCEPT_GUID?0:w.qty),0);
      if (!prices.length && !barcodes.length && !stock) continue;
      const categoryGuid = cats.has(r.Parent_Key)?r.Parent_Key:null;
      const wholesaleStock = wholesaleAvailable(stock,split,undefined,shopReserve({categoryGuid},originals,policy));
      counts.eligible++;
      if (r.ФайлКартинки_Key && !r.ФайлКартинки_Key.startsWith("00000000-")) counts.withPhoto++;
      if (barcodes.length) counts.withBarcode++;
      if (stock) counts.stocked++;
      if (!apply) continue;
      try {
        await db.product.create({data:{
          guid,name:r.Description.trim(),article:r.Code,hidden:false,teamImport:true,stock,wholesaleStock,
          hasDiscount:prices.some(p=>p.priceType==="discount"),categoryGuid,categoryGuid1C:categoryGuid,barcode:barcodes.find(b=>!b.unitRef)?.barcode??barcodes[0]?.barcode??null,
          prices:{create:prices},barcodes:{create:barcodes},
          warehouseStock:{create:split.map(w=>({warehouseGuid:w.guid,qty:w.qty}))},
        }});
        counts.created++;
      } catch (e) {
        if (e.code!=="P2002" || !(await db.product.findUnique({where:{guid},select:{id:true}}))) throw e;
      }
    }
    return counts;
  };
  const counts = apply ? await withPriceImportLock(createMissing) : await createMissing();
  console.log("REPORT",JSON.stringify(counts));
  // Regular exchanges also retry any photos left over after the batch limit.
  if (counts.created && counts.withPhoto) {
    execFileSync(process.execPath, [fileURLToPath(new URL("./sync-main-photos.js",import.meta.url)), "--apply", "--missing-team"], {stdio:"inherit"});
  }
}
run().catch(e=>{console.error("FAIL",e.message.slice(-450));process.exitCode=1}).finally(()=>db.$disconnect());
