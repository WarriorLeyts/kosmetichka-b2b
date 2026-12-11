// A customer → his counterparty in a 1С group («Менеджер 1С» chosen in an order, lib/onecCustomers.ts):
// an existing counterparty is moved to the group's folder; a new customer gets a counterparty there,
// with a contract «С покупателем», the same as the old 1С integration made for site customers.
import { odataCreate, odataGet, odataPatch } from "./onec-odata.js";
import { canonicalGroupName } from "./onec-groups.js";
import { createContract, findCounterparty, isGuid, orderTemplate, phoneCounterpartyRefs, clearCounterpartyPhoneCache, defaultCounterpartyAccounts, ensureCounterpartyAccounts } from "./onec-orders.js";

const CP = "Catalog_Контрагенты";
const CONTRACT = "Catalog_ДоговорыКонтрагентов";
// the accounting accounts every buyer has (copied from the template counterparty)
const ACCOUNTS = ["СчетУчетаРасчетовСПокупателем_Key", "СчетУчетаАвансовПокупателя_Key", "СчетУчетаРасчетовСПоставщиком_Key", "СчетУчетаАвансовПоставщику_Key"];

/** 8 digits+ → 8XXXXXXXXXX (what 1С keeps in НомерТелефонаДляПоиска) */
export function phone8(phone) {
  let d = String(phone || "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("7")) d = "8" + d.slice(1);
  if (d.length === 10) d = "8" + d;
  return d.length === 11 ? d : "";
}

/** folder name → ref of the group folders (not deleted). */
export async function groupFolders(env = process.env) {
  const rows = await odataGet(CP, { $select: "Ref_Key,Description,DeletionMark", $filter: "IsFolder eq true" }, env);
  return new Map(rows.filter((r) => !r.DeletionMark).map((r) => [String(r.Description || "").trim(), r.Ref_Key]));
}

/**
 * The counterparty body for a new site customer (pure).
 * @param {{ name?: string | null, phone?: string, parentRef: string, template?: Record<string, any>, phoneKindRef?: string | null }} p
 * @returns {Record<string, any>}
 */
export function counterpartyBody({ name, phone, parentRef, template = {}, phoneKindRef = null }) {
  const contact = String(name || "").trim().replace(/\s+/g, " ");
  const nm = [contact, phone].filter(Boolean).join(" ");
  const body = {
    Description: nm,
    НаименованиеПолное: nm,
    Parent_Key: parentRef,
    Покупатель: true,
    ЮридическоеФизическоеЛицо: "ФизическоеЛицо",
    ВидКонтрагента: "ФизическоеЛицо",
    ВестиРасчетыПоДоговорам: true,
    ВестиРасчетыПоЗаказам: true,
    ВестиУчетОплатыПоСчетам: true,
    ВестиРасчетыПоДокументам: true,
    ОсновныеСведения: [contact, phone].filter(Boolean).join("\n"),
  };
  for (const k of ACCOUNTS) if (isGuid(template[k])) body[k] = template[k];
  if (phone) {
    body.НомерТелефонаДляПоиска = phone;
    if (phoneKindRef) {
      body.КонтактнаяИнформация = [
        {
          LineNumber: "1",
          Тип: "Телефон",
          Вид_Key: phoneKindRef,
          Представление: phone,
          НомерТелефона: phone,
          НомерТелефонаБезКодов: phone,
          ЗначенияПолей: `<КонтактнаяИнформация xmlns="http://www.v8.1c.ru/ssl/contactinfo" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" Представление="${phone}"><Состав xsi:type="НомерТелефона" КодСтраны="" КодГорода="" Номер="${phone}" Добавочный=""/></КонтактнаяИнформация>`,
          Значение: JSON.stringify({ version: 4, value: phone, type: "Телефон", number: phone }),
        },
      ];
    }
  }
  return body;
}

async function hasBuyerContract(ref, orgRef, env) {
  const rows = await odataGet(CONTRACT, { $select: "Ref_Key,ВидДоговора,Организация_Key,DeletionMark", $filter: `Owner eq cast(guid'${ref}', 'Catalog_Контрагенты')` }, env);
  return rows.some((c) => c.ВидДоговора === "СПокупателем" && !c.DeletionMark && (!orgRef || c.Организация_Key === orgRef));
}

/**
 * Puts the customer's counterparty into the group folder. customer: { oneCId, phone, name, companyName, priceType }.
 * → { ref, created, moved, contractCreated }
 */
/** @param {any} customer @param {string} group @param {any} env @param {string|null} folderRef */
export async function assignCounterparty(customer, group, env = process.env, folderRef = null) {
  const locks = (globalThis.__onecCustomerAssignmentLocks ??= new Map());
  const key = `${env.ODATA_BASE_URL || ""}:${env.ODATA_USER || ""}:${phone8(customer.phone) || customer.oneCId || "no-phone"}`;
  const previous = locks.get(key) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  const tail = previous.then(() => current);
  locks.set(key, tail);
  await previous;
  try { return await assignUnlocked(customer, group, env, folderRef); }
  finally { release(); if (locks.get(key) === tail) locks.delete(key); }
}

async function assignUnlocked(customer, group, env, folderRef) {
  if (customer.oneCId && !isGuid(customer.oneCId)) throw new Error("Код контрагента 1С должен быть корректным GUID");
  let parentRef;
  if (folderRef) {
    if (!isGuid(folderRef)) throw new Error("Некорректный ID папки менеджера 1С");
    const folder = await odataGet(`${CP}(guid'${folderRef}')`, { $select: "Ref_Key,IsFolder,DeletionMark" }, env);
    if (!folder.IsFolder || folder.DeletionMark || String(folder.Ref_Key).toLowerCase() !== folderRef.toLowerCase()) throw new Error("Папка менеджера 1С удалена или недоступна");
    parentRef = folderRef;
  } else {
    const folders = await groupFolders(env);
    parentRef = folders.get(canonicalGroupName(group));
  }
  if (!parentRef) throw new Error(`В 1С нет папки «${group}»`);
  const tpl = await orderTemplate(env);
  const phone = phone8(customer.phone);
  let ref = await findCounterparty(customer.oneCId, phone, env);
  if (customer.oneCId && ref?.toLowerCase() !== customer.oneCId.toLowerCase()) throw new Error("Указанный контрагент 1С не найден. Проверьте код 1С перед назначением менеджера.");
  let matchedInFolder = false;
  if (!ref && !customer.oneCId && phone) {
    // Choosing a manager supplies explicit context: a buyer already in that folder wins over
    // another buyer with the same phone elsewhere (for example, an employee account).
    const candidates = (await phoneCounterpartyRefs(phone, env, { buyersOnly: true })).filter(isGuid);
    if (candidates.length) {
      const rows = await odataGet(CP, {
        $select: "Ref_Key,Parent_Key,Покупатель,DeletionMark,IsFolder",
        $filter: `Parent_Key eq guid'${parentRef}' and Покупатель eq true and DeletionMark eq false and IsFolder eq false and (${candidates.map(id => `Ref_Key eq guid'${id}'`).join(" or ")})`,
      }, env);
      const inFolder = [...new Set(rows.filter(r => candidates.includes(r.Ref_Key) && r.Parent_Key === parentRef && r.Покупатель === true && !r.DeletionMark && !r.IsFolder).map(r => r.Ref_Key))];
      if (inFolder.length > 1) throw new Error("В выбранной папке менеджера несколько покупателей с этим телефоном. Выберите нужный код 1С вручную.");
      if (inFolder.length === 1) { ref = inFolder[0]; matchedInFolder = true; }
    }
  }
  let created = false;
  let moved = false;
  if (ref) {
    await ensureCounterpartyAccounts(ref, env);
    const cur = await odataGet(`${CP}(guid'${ref}')`, { $select: "Ref_Key,Parent_Key" }, env);
    if (cur.Parent_Key !== parentRef) {
      if (matchedInFolder) throw new Error("Папка найденного покупателя изменилась во время назначения. Повторите выбор менеджера.");
      await odataPatch(CP, ref, { Parent_Key: parentRef }, env);
      moved = true;
    }
  } else {
    if (customer.oneCId) throw new Error("Указанный контрагент 1С не найден. Проверьте код 1С перед назначением менеджера.");
    if (!phone) throw new Error("У клиента нет телефона — контрагента в 1С не по чему найти потом");
    const matches = await phoneCounterpartyRefs(phone, env);
    if (matches.length > 1) throw new Error("В 1С несколько контрагентов с этим телефоном. Выберите нужный код 1С вручную.");
    if (matches.length === 1) throw new Error("Контрагент появился в 1С во время проверки. Повторите назначение менеджера.");
    const same = (await odataGet(CP, { $select: "Ref_Key,DeletionMark,IsFolder", $filter: `НомерТелефонаДляПоиска eq '${phone}'` }, env)).filter((r) => !r.DeletionMark && !r.IsFolder);
    if (same.length > 1) throw new Error(`В 1С несколько контрагентов с телефоном ${phone} — привяжите клиента к нужному вручную`);
    if (same.length === 1) throw new Error("Контрагент появился в 1С во время проверки. Повторите назначение менеджера.");
    // Keep the template phone kind; resolve a complete set of standard accounts independently.
    const sample = isGuid(tpl.Контрагент_Key) ? await odataGet(`${CP}(guid'${tpl.Контрагент_Key}')`, {}, env) : {};
    const phoneKind = (sample.КонтактнаяИнформация || []).find((r) => r.Тип === "Телефон")?.Вид_Key ?? null;
    const accounts = await defaultCounterpartyAccounts(env);
    const body = counterpartyBody({ name: customer.name?.trim() || customer.companyName, phone, parentRef, template: { ...sample, ...accounts }, phoneKindRef: phoneKind });
    ref = (await odataCreate(CP, body, env)).Ref_Key;
    clearCounterpartyPhoneCache();
    await ensureCounterpartyAccounts(ref, env);
    created = true;
  }
  let contractCreated = false;
  if (!(await hasBuyerContract(ref, tpl.Организация_Key, env))) {
    await createContract(ref, customer.priceType, tpl, env);
    contractCreated = true;
  }
  return { ref, created, moved, contractCreated };
}
