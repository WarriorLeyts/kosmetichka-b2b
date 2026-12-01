import { describe, expect, it } from "vitest";
import { freeCardOffer } from "./freeCardPromotion";
import { LEGACY_CAMPAIGN } from "./campaign";
import { campaignFromPromo, promoSchema } from "./promoSchema";
const campaign = { ...LEGACY_CAMPAIGN, startsAt: "2026-12-01T00:00:00+03:00", endsAt: "2027-01-01T00:00:00+03:00", freeCardMin: 3990 };
const now = Date.parse("2026-12-01T12:00:00+03:00"), customer = { priceType: "retail", loyaltyCard: null, maxmaDiscount: false };
const goods = (retailPrice: number) => ({ name: "Крем", retailPrice, discountPrice: 3700, quantity: 1 });
describe("December free card qualification", () => {
 it.each([[3990, false], [3991, true], [4200, true]])("uses retail %s strictly above threshold", (price, eligible) => {
  expect(freeCardOffer([goods(Number(price))], customer, campaign, now).eligible).toBe(eligible);
 });
 it("does not count the paid card in the qualifying sum", () => {
  expect(freeCardOffer([goods(3500), { name: "Карта Косметичка", retailPrice: 990, quantity: 1 }], customer, campaign, now).eligible).toBe(false);
 });
 it("qualifies with the current promo-retail price, not crossed-out retail", () => {
  expect(freeCardOffer([{ ...goods(5000), regularPrices: { retailPrice: 5000 }, promoRetailPrice: 3500 }], customer, campaign, now).eligible).toBe(false);
 });
 it.each([null, { priceType: "wholesale" }, { priceType: "franchise" }, { ...customer, loyaltyCard: "900001", maxmaDiscount: true }])("rejects ineligible customers %j", who => {
  expect(freeCardOffer([goods(5000)], who, campaign, now).eligible).toBe(false);
 });
 it("expires precisely at the exclusive Moscow end time and is off without the setting", () => {
  expect(freeCardOffer([goods(5000)], customer, campaign, Date.parse(campaign.endsAt)).eligible).toBe(false);
  expect(freeCardOffer([goods(5000)], customer, { ...campaign, freeCardMin: null }, now).eligible).toBe(false);
 });
 it("publishes the gift setting through the real CMS schema and campaign policy", () => {
  const promo = promoSchema.parse({ enabled: true, startsAt: campaign.startsAt, endsAt: campaign.endsAt, pricing: { usePromoPrices: true, wholesaleMin: 5000, bigWholesaleMin: 25000, discountSteps: [], freeCardMin: 3990 } });
  expect(campaignFromPromo(promo).freeCardMin).toBe(3990);
 });
});
