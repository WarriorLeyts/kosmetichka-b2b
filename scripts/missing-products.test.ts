import { expect, it } from "vitest";
import { activeItem, sellingPrices } from "./missing-products.js";

const item = {Ref_Key:"p", Code:"123", Description:"Парфюм", ТипНоменклатуры:"Запас",
  Недействителен:false, ИсключитьИзПрайсЛистов:false, DeletionMark:false, IsFolder:false};
it("never plans existing products including edited and hidden ones", () => {
  expect(activeItem(item,new Set(["p"]))).toBe(false);
  expect(activeItem(item,new Set())).toBe(true);
});
it.each([{Недействителен:true},{ИсключитьИзПрайсЛистов:true},{DeletionMark:true},{IsFolder:true},
  {ТипНоменклатуры:"Услуга"},{Description:"тест"},{Description:"-"},{Description:"Бонусная карта"}])("excludes %o", patch=>{
  expect(activeItem({...item,...patch},new Set())).toBe(false);
});
it("only imports active non-variant selling prices, never costs",()=>{
  const base={ВидЦен_Key:"r",Цена:99,Актуальность:true,Характеристика_Key:"00000000-0000-0000-0000-000000000000"};
  const types=new Map([["r","Розница"],["c","Себестоимость"],["a","Акция Опт"]]);
  expect(sellingPrices([base,{...base,ВидЦен_Key:"c"},{...base,Цена:50,Актуальность:false},
    {...base,Цена:70,Характеристика_Key:"v"},{...base,ВидЦен_Key:"a",Цена:90}],types))
    .toEqual([{priceType:"retail",price:99},{priceType:"promo_wholesale",price:90}]);
});
