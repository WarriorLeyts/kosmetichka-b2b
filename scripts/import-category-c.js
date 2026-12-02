/** Initial/full reconciliation of MEGA's additional property. Normal exchanges import it in import-catalog.js. */
import { PrismaClient } from '@prisma/client';
import { XMLParser } from 'fast-xml-parser';
import fs from 'node:fs';
import path from 'node:path';
import { databasePoolUrl } from './database-pool.js';
import { odataAll, odataConfigured } from './onec-odata.js';
import { CATEGORY_C_MEGA_PROPERTY, categoryCMegaValues, syncCategoryCMega } from './category-c.js';
import { persistCategoryCValues } from './category-c-settings.js';
import { withPriceImportLock } from './price-import-lock.js';
import { refreshWholesaleStock } from './wholesale-stock-policy.js';
const db = new PrismaClient({ datasourceUrl: databasePoolUrl(process.env.DATABASE_URL, 'import') });
try {
  if (!odataConfigured()) throw new Error('Для полной сверки категории С требуется OData');
  const file = path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), '1c', 'import.xml');
  const info = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' }).parse(fs.readFileSync(file, 'utf8')).КоммерческаяИнформация;
  const values = categoryCMegaValues(info?.Классификатор);
  if (!values.size) throw new Error('В классификаторе нет значений «Категория С МЕГА»; сверка отменена');
  const rows = await odataAll('Catalog_Номенклатура_ДополнительныеРеквизиты', {
    $filter: `Свойство_Key eq guid'${CATEGORY_C_MEGA_PROPERTY}'`, $select: 'Ref_Key,Свойство_Key,Значение',
  });
  await persistCategoryCValues(db, values);
  await withPriceImportLock(async () => {
  console.log('Категория С МЕГА:', JSON.stringify(await syncCategoryCMega(db, rows, values)));
  console.log('Доступный остаток:', JSON.stringify(await refreshWholesaleStock(db)));
  });
} catch (error) { console.error(error); process.exitCode = 1; }
finally { await db.$disconnect(); }
