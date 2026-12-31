import { describe, expect, it } from "vitest";
import { decemberDrawForOrder, decemberDrawParticipation } from "./decemberDraw";
import { LEGACY_CAMPAIGN } from "./campaign";
const campaign = { ...LEGACY_CAMPAIGN, startsAt: "2026-12-01T00:00:00+03:00", endsAt: "2027-01-01T00:00:00+03:00" };
const now = Date.parse("2026-12-01T15:00:00+03:00");
describe("Mega December draw eligibility", () => {
 it("qualifies at 3990 before card repricing, freezes 4200 regardless of a final 3700", () => {
  expect(decemberDrawParticipation("retail", 3990, campaign, now)).not.toBeNull();
  expect(decemberDrawParticipation("retail", 3989, campaign, now)).toBeNull();
  const entry = decemberDrawParticipation("retail", 4200, campaign, now);
  expect(decemberDrawForOrder(entry, "pending", now)?.qualifyingSubtotal).toBe(4200);
 });
 it.each(["wholesale", "big_wholesale", "franchise"])("does not promise retail spins to %s", type => {
  expect(decemberDrawParticipation(type, 300000, campaign, now)).toBeNull();
 });
 it("hides cancelled, ended and invalid entries and issues no new entry after the end", () => {
  const entry = decemberDrawParticipation("retail", 4200, campaign, now);
  expect(decemberDrawForOrder(entry, "cancelled", now)).toBeNull();
  expect(decemberDrawForOrder(entry, "pending", Date.parse(campaign.endsAt))).toBeNull();
  expect(decemberDrawForOrder({ campaignId: "forged", qualifyingSubtotal: 4200 }, "pending", now)).toBeNull();
  expect(decemberDrawParticipation("retail", 4200, campaign, Date.parse(campaign.endsAt))).toBeNull();
 });
});
it("closes the draw at 18:30 Moscow and leaves existing registration records intact", () => {
  const end = Date.parse("2026-12-31T15:30:00Z");
  const entry = Object.freeze({ ...decemberDrawParticipation("retail", 3990, campaign, end - 1), endsAt: campaign.endsAt });
  expect(decemberDrawForOrder(entry, "pending", end - 1)?.qualifyingSubtotal).toBe(3990);
  expect(decemberDrawForOrder(entry, "pending", end)).toBeNull();
  expect(decemberDrawParticipation("retail", 3990, campaign, end)).toBeNull();
  expect(entry.endsAt).toBe(campaign.endsAt);
});
