import { beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ odataGet: vi.fn(), odataCreate: vi.fn(), odataPatch: vi.fn(), findCounterparty: vi.fn(), phoneCounterpartyRefs: vi.fn(), orderTemplate: vi.fn(), createContract: vi.fn(), defaultCounterpartyAccounts: vi.fn(), ensureCounterpartyAccounts: vi.fn() }));
vi.mock("../scripts/onec-odata.js", () => ({ odataGet: io.odataGet, odataCreate: io.odataCreate, odataPatch: io.odataPatch }));
vi.mock("../scripts/onec-orders.js", async (original) => ({ ...await original<typeof import("../scripts/onec-orders.js")>(), findCounterparty: io.findCounterparty, phoneCounterpartyRefs: io.phoneCounterpartyRefs, orderTemplate: io.orderTemplate, createContract: io.createContract, defaultCounterpartyAccounts: io.defaultCounterpartyAccounts, ensureCounterpartyAccounts: io.ensureCounterpartyAccounts }));
import { assignCounterparty, counterpartyBody } from "../scripts/onec-counterparty.js";

const OWNER = "11111111-1111-1111-1111-111111111111";
const FOLDER = "22222222-2222-2222-2222-222222222222";
const ORG = "33333333-3333-3333-3333-333333333333";
const ACCOUNTS = {
  СчетУчетаРасчетовСПокупателем_Key: OWNER,
  СчетУчетаАвансовПокупателя_Key: FOLDER,
  СчетУчетаРасчетовСПоставщиком_Key: ORG,
  СчетУчетаАвансовПоставщику_Key: "44444444-4444-4444-4444-444444444444",
};
const customer = { name: " Мадина ", companyName: "Магазин косметики", phone: "+7 (963) 706-79-85", priceType: "wholesale", oneCId: null };
beforeEach(() => {
  vi.resetAllMocks();
  io.defaultCounterpartyAccounts.mockResolvedValue(ACCOUNTS);
  io.ensureCounterpartyAccounts.mockResolvedValue([]);
  io.findCounterparty.mockResolvedValue(null);
  io.phoneCounterpartyRefs.mockResolvedValue([]);
  io.orderTemplate.mockResolvedValue({ Организация_Key: ORG });
  io.odataGet.mockImplementation(async (entity: string, params: { $filter?: string } = {}) => {
    if (params.$filter === "IsFolder eq true") return [{ Ref_Key: FOLDER, Description: "Раяна", DeletionMark: false }];
    if (entity === "Catalog_ДоговорыКонтрагентов") return [{ ВидДоговора: "СПокупателем", Организация_Key: ORG, DeletionMark: false }];
    if (entity.startsWith("Catalog_Контрагенты(guid")) return { Ref_Key: OWNER, Parent_Key: FOLDER };
    return [];
  });
  io.odataCreate.mockResolvedValue({ Ref_Key: OWNER });
});
describe("wholesale counterparty name and manager folder", () => {
  it("an old screen uses the renamed folder and keeps an already linked counterparty", async () => {
    io.findCounterparty.mockResolvedValue(OWNER);
    io.odataGet.mockResolvedValueOnce([{ Ref_Key: FOLDER, Description: "Бажаева Тамила", DeletionMark: false }]).mockResolvedValueOnce({ Parent_Key: FOLDER });
    const result = await assignCounterparty({ ...customer, oneCId: OWNER }, "Даудова Радима", process.env);
    expect(result).toMatchObject({ ref: OWNER, created: false, moved: false });
    expect(io.odataPatch).not.toHaveBeenCalled();
    expect(io.odataCreate).not.toHaveBeenCalled();
  });
  it("serializes duplicate assignment requests for the same phone", async () => {
    let created = false;
    io.findCounterparty.mockImplementation(async () => created ? OWNER : null);
    io.odataCreate.mockImplementation(async () => { await new Promise(resolve => setTimeout(resolve, 10)); created = true; return { Ref_Key: OWNER }; });
    const result = await Promise.all([assignCounterparty(customer, "Раяна", process.env), assignCounterparty(customer, "Раяна", process.env)]);
    expect(io.odataCreate).toHaveBeenCalledTimes(1);
    expect(result.map(r => r.created)).toEqual([true, false]);
  });
  it("never creates a duplicate when aliases match several counterparties", async () => {
    io.phoneCounterpartyRefs.mockResolvedValue([OWNER, ORG]);
    await expect(assignCounterparty(customer, "Раяна", process.env)).rejects.toThrow("несколько контрагентов");
    expect(io.odataCreate).not.toHaveBeenCalled();
  });
  it("reuses the unique buyer in the selected manager folder when an employee buyer shares the phone", async () => {
    io.phoneCounterpartyRefs.mockResolvedValue([OWNER, ORG]);
    const original = io.odataGet.getMockImplementation()!;
    io.odataGet.mockImplementation(async (entity: string, params: { $filter?: string } = {}) => params.$filter?.includes("Покупатель eq true")
      ? [{ Ref_Key: OWNER, Parent_Key: FOLDER, Покупатель: true, DeletionMark: false, IsFolder: false }]
      : original(entity, params));
    const result = await assignCounterparty(customer, "Раяна", process.env);
    expect(result).toMatchObject({ ref: OWNER, created: false, moved: false });
    expect(io.phoneCounterpartyRefs).toHaveBeenCalledWith("89637067985", process.env, { buyersOnly: true });
    expect(io.ensureCounterpartyAccounts).toHaveBeenCalledWith(OWNER, process.env);
    expect(io.odataCreate).not.toHaveBeenCalled(); expect(io.odataPatch).not.toHaveBeenCalled();
  });
  it("does not guess between two buyers inside the selected folder", async () => {
    io.phoneCounterpartyRefs.mockResolvedValue([OWNER, ORG]);
    const original = io.odataGet.getMockImplementation()!;
    io.odataGet.mockImplementation(async (entity: string, params: { $filter?: string } = {}) => params.$filter?.includes("Покупатель eq true")
      ? [OWNER, ORG].map(Ref_Key => ({ Ref_Key, Parent_Key: FOLDER, Покупатель: true }))
      : original(entity, params));
    await expect(assignCounterparty(customer, "Раяна", process.env)).rejects.toThrow("В выбранной папке менеджера несколько покупателей");
    expect(io.ensureCounterpartyAccounts).not.toHaveBeenCalled(); expect(io.odataCreate).not.toHaveBeenCalled(); expect(io.odataPatch).not.toHaveBeenCalled();
  });
  it("rejects deleted, supplier-only, foreign-folder or unexpected records in a scoped match", async () => {
    io.phoneCounterpartyRefs.mockResolvedValue([OWNER, ORG]);
    const original = io.odataGet.getMockImplementation()!;
    io.odataGet.mockImplementation(async (entity: string, params: { $filter?: string } = {}) => params.$filter?.includes("Покупатель eq true")
      ? [{ Ref_Key: OWNER, Parent_Key: FOLDER, Покупатель: true, DeletionMark: true }, { Ref_Key: ORG, Parent_Key: FOLDER, Покупатель: false }, { Ref_Key: OWNER, Parent_Key: ORG, Покупатель: true }, { Ref_Key: FOLDER, Parent_Key: FOLDER, Покупатель: true }]
      : original(entity, params));
    await expect(assignCounterparty(customer, "Раяна", process.env)).rejects.toThrow("несколько контрагентов");
    expect(io.odataCreate).not.toHaveBeenCalled(); expect(io.odataPatch).not.toHaveBeenCalled();
  });
  it("does not move an ambiguously matched buyer if its folder changes before assignment", async () => {
    io.phoneCounterpartyRefs.mockResolvedValue([OWNER, ORG]);
    const original = io.odataGet.getMockImplementation()!;
    io.odataGet.mockImplementation(async (entity: string, params: { $filter?: string } = {}) => {
      if (params.$filter?.includes("Покупатель eq true")) return [{ Ref_Key: OWNER, Parent_Key: FOLDER, Покупатель: true }];
      if (entity.startsWith("Catalog_Контрагенты(guid")) return { Ref_Key: OWNER, Parent_Key: ORG };
      return original(entity, params);
    });
    await expect(assignCounterparty(customer, "Раяна", process.env)).rejects.toThrow("Папка найденного покупателя изменилась");
    expect(io.odataCreate).not.toHaveBeenCalled(); expect(io.odataPatch).not.toHaveBeenCalled();
  });
  it("does not replace an explicit unavailable ID with a phone match or a new counterparty", async () => {
    io.findCounterparty.mockResolvedValue(ORG);
    await expect(assignCounterparty({ ...customer, oneCId: OWNER }, "Раяна", process.env)).rejects.toThrow("Проверьте код 1С");
    expect(io.odataCreate).not.toHaveBeenCalled(); expect(io.odataPatch).not.toHaveBeenCalled();
  });
  it("creates contact + normalised phone in the chosen manager's folder, even when company is filled", async () => {
    const result = await assignCounterparty(customer, "Раяна", process.env);
    expect(result.created).toBe(true);
    expect(io.odataCreate).toHaveBeenCalledWith("Catalog_Контрагенты", expect.objectContaining({ Description: "Мадина 89637067985", НаименованиеПолное: "Мадина 89637067985", НомерТелефонаДляПоиска: "89637067985", Parent_Key: FOLDER }), process.env);
  });
  it("keeps an existing counterparty's name and moves only its folder when needed", async () => {
    io.findCounterparty.mockResolvedValue(OWNER);
    io.odataGet.mockResolvedValueOnce([{ Ref_Key: FOLDER, Description: "Раяна", DeletionMark: false }]).mockResolvedValueOnce({ Parent_Key: ORG });
    const result = await assignCounterparty(customer, "Раяна", process.env);
    expect(result.created).toBe(false);
    expect(result.moved).toBe(true);
    expect(io.odataCreate).not.toHaveBeenCalled();
    expect(io.odataPatch).toHaveBeenCalledWith("Catalog_Контрагенты", OWNER, { Parent_Key: FOLDER }, process.env);
  });
  it("creates all accounts even without a populated template and confirms the result", async () => {
    await assignCounterparty(customer, "Раяна", process.env);
    expect(io.odataCreate).toHaveBeenCalledWith("Catalog_Контрагенты", expect.objectContaining(ACCOUNTS), process.env);
    expect(io.ensureCounterpartyAccounts).toHaveBeenCalledWith(OWNER, process.env);
  });
  it("does not create a counterparty if standard accounts cannot be resolved", async () => {
    io.defaultCounterpartyAccounts.mockRejectedValue(new Error("Счёт не найден"));
    await expect(assignCounterparty(customer, "Раяна", process.env)).rejects.toThrow("Счёт не найден");
    expect(io.odataCreate).not.toHaveBeenCalled();
    expect(io.createContract).not.toHaveBeenCalled();
  });
  it("does not continue assignment if 1С did not save the new accounts", async () => {
    io.ensureCounterpartyAccounts.mockRejectedValue(new Error("1С не подтвердила"));
    await expect(assignCounterparty(customer, "Раяна", process.env)).rejects.toThrow("1С не подтвердила");
    expect(io.createContract).not.toHaveBeenCalled();
  });
  it("checks an existing counterparty before moving its folder", async () => {
    io.findCounterparty.mockResolvedValue(OWNER);
    io.ensureCounterpartyAccounts.mockRejectedValue(new Error("Счета недоступны"));
    await expect(assignCounterparty(customer, "Раяна", process.env)).rejects.toThrow("Счета недоступны");
    expect(io.odataPatch).not.toHaveBeenCalled();
    expect(io.odataCreate).not.toHaveBeenCalled();
  });
  it("does not duplicate the phone for a customer without a name and keeps names on one line", () => {
    expect(counterpartyBody({ phone: "89637067985", parentRef: FOLDER }).Description).toBe("89637067985");
    expect(counterpartyBody({ name: " Мадина\n  Иванова ", phone: "89637067985", parentRef: FOLDER }).Description).toBe("Мадина Иванова 89637067985");
  });
});

it("uses the registered folder ID after any rename even if another folder reuses the old title", async () => {
 io.findCounterparty.mockResolvedValue(OWNER);
 io.odataGet.mockResolvedValueOnce({Ref_Key:FOLDER,IsFolder:true,DeletionMark:false}).mockResolvedValueOnce({Ref_Key:OWNER,Parent_Key:FOLDER});
 const result=await assignCounterparty({...customer,oneCId:OWNER},"Старое название",process.env,FOLDER);
 expect(result).toMatchObject({ref:OWNER,created:false,moved:false});
 expect(io.odataGet).toHaveBeenNthCalledWith(1,`Catalog_Контрагенты(guid'${FOLDER}')`,expect.anything(),process.env);
 expect(io.odataCreate).not.toHaveBeenCalled();expect(io.odataPatch).not.toHaveBeenCalled();
});
it("refuses a deleted registered manager folder instead of moving a counterparty elsewhere", async () => {
 io.odataGet.mockResolvedValueOnce({Ref_Key:FOLDER,IsFolder:true,DeletionMark:true});
 await expect(assignCounterparty({...customer,oneCId:OWNER},"Старое название",process.env,FOLDER)).rejects.toThrow("удалена или недоступна");
 expect(io.odataPatch).not.toHaveBeenCalled();expect(io.odataCreate).not.toHaveBeenCalled();
});
