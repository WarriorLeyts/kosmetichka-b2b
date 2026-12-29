import { PrismaClient } from "@prisma/client";
import { odataGet } from "./onec-odata.js";
import { managedPhoto, gallery } from "./photo-policy.js";
import sharp from "sharp";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const db = new PrismaClient();
const apply = process.argv.includes("--apply");
const root = path.resolve(process.env.DATA_DIR || "data", "1c");
const zero = "00000000-0000-0000-0000-000000000000";
const valid = id => /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) && id !== zero;
const fileType = "Catalog_НоменклатураПрисоединенныеФайлы";

async function fetchPhoto(owner, ref) {
  const [file] = await odataGet(fileType, {
    $filter: "Ref_Key eq guid'" + ref + "'",
    $select: "ВладелецФайла_Key,DeletionMark,Размер",
  });
  if (file?.ВладелецФайла_Key !== owner || file.DeletionMark ||
      !(file.Размер > 0 && file.Размер <= 20000000)) throw Error("invalid attachment");
  const [link] = await odataGet("InformationRegister_ХранилищеФайлов", {
    $filter: "Файл eq cast(guid'" + ref + "', '" + fileType + "')", $top: 1,
  });
  const key = link?.ХранилищеДвоичныхДанных_Key;
  if (link?.Файл !== ref || !valid(key)) throw Error("invalid storage link");
  const [data] = await odataGet("Catalog_ХранилищеДвоичныхДанных", {
    $filter: "Ref_Key eq guid'" + key + "'",
  });
  const bytes = Buffer.from(data.ДвоичныеДанные_Base64Data, "base64");
  if (data.DeletionMark || bytes.length !== Number(file.Размер)) throw Error("invalid bytes");
  const img = sharp(bytes, { limitInputPixels: 50000000 });
  const {format, width, height} = await img.metadata();
  if (!["png","jpeg","webp","gif"].includes(format) || !width || !height) throw Error("invalid format");
  const stats = await img.flatten({background:"white"}).stats();
  if (stats.channels.slice(0,3).every(c => c.min > 220)) throw Error("blank");
  return img.rotate().resize(1600,1600,{fit:"inside",withoutEnlargement:true}).webp({quality:90}).toBuffer();
}

async function sync() {
  const rows = await odataGet("Catalog_Номенклатура", {
    $select:"Ref_Key,ФайлКартинки_Key",
    $filter:"DeletionMark eq false and ФайлКартинки_Key ne guid'" + zero + "'",
  });
  const where = process.argv.includes("--missing-team") ? { teamImport:true, hidden:false, images:{none:{}} } : {};
  const products = await db.product.findMany({where,select:{guid:true,id:true,images:gallery}});
  const map = new Map(products.map(p=>[p.guid,p]));
  const counts = {checked:0, protected:0, planned:0, updated:0, blank:0, errors:0};
  for (const {Ref_Key:guid, ФайлКартинки_Key:ref} of rows) {
    const product = map.get(guid);
    if (!product || !valid(guid) || !valid(ref)) continue;
    counts.checked++;
    const [old] = product.images;
    if (product.images.length > 1 || (old && !managedPhoto(guid, old))) {
      counts.protected++;
      continue;
    }
    const owner = guid.replaceAll("-","");
    const photo = ref.replaceAll("-","");
    const dest = "onec-main/" + owner + "_" + photo + ".webp";
    if (old?.path === dest || old?.path.toLowerCase().includes("_" + photo + ".")) continue;
    if (counts.updated >= 50 || counts.errors >= 10) break;
    counts.planned++;
    try {
      if (apply) await fs.access(path.join(root,"import_files"));
      const buffer = await fetchPhoto(guid, ref);
      console.log("PHOTO",product.id, old?.path, dest, buffer.length);
      if (!apply) continue;
      const target = path.join(root,dest);
      await fs.mkdir(path.dirname(target),{recursive:true});
      const tmp = target + "." + randomUUID();
      await fs.writeFile(tmp,buffer,{flag:"wx"});
      await fs.rename(tmp,target);
      await db.$transaction(async tx => {
        const current = await tx.product.findUnique({where:{id:product.id},select:{guid:true,images:gallery}});
        const now = current?.images[0];
        if (current?.guid !== guid || current.images.length !== product.images.length ||
            now?.id !== old?.id || now?.path !== old?.path || (now && !managedPhoto(guid,now))) throw Error("gallery changed");
        if (old) await tx.productImage.update({where:{id:old.id},data:{path:dest}});
        else await tx.productImage.create({data:{productId:product.id,path:dest}});
      },{isolationLevel:"Serializable"});
      counts.updated++;
    } catch(e) {
      if (e.message === "blank") { counts.blank++; console.log("PHOTO_BLANK",product.id); continue; }
      counts.errors++;
      console.error("PHOTO_ERROR",product.id,e.message.slice(0,160));
    }
  }
  console.log("PHOTO_TOTAL",JSON.stringify(counts));
  if (counts.errors) process.exitCode = 1;
}
sync().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>db.$disconnect());
