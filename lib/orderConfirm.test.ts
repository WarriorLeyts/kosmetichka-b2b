import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ order: { findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() }, orderMessage: { create: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
const n = vi.hoisted(() => ({ notify: vi.fn(async () => ({ customers: 1, devices: 1 })) }));
vi.mock("@/lib/notify", () => n);
vi.mock("@/lib/staffNotify", () => ({ notifyStaffLater: vi.fn() }));

import { confirmOrderFor, isAwaiting, needsConfirm, sendConfirmReminders, waitingSince } from "./orderConfirm";

beforeEach(() => vi.clearAllMocks());

it.each([undefined, { id: 8, name: "Менеджер" }])("marks customer and staff confirmation notes as automatic", async staff => {
  db.order.update.mockResolvedValue({}); db.orderMessage.create.mockResolvedValue({ id: 9 });
  expect(await confirmOrderFor({ id: 7, status: "consultation", confirmRequestedAt: new Date(), customerConfirmed: false }, staff)).toBeNull();
  expect(db.orderMessage.create).toHaveBeenCalledWith({ data: expect.objectContaining({ orderId: 7, source: "customer", automatic: true }) });
});

it("pausing hides confirmation without clearing its saved data; restoring re-enables it", async () => {
  const held = { id: 7, status: "no_contact", confirmRequestedAt: new Date(), customerConfirmed: false };
  expect(waitingSince(held)).toBeNull(); expect(needsConfirm(held)).toBe(false);
  expect(await confirmOrderFor(held)).toContain("Сначала верните его в работу");
  expect(db.order.update).not.toHaveBeenCalled();
  expect(needsConfirm({ ...held, status: "consultation" })).toBe(true);
});

describe("confirmation reminders", () => {
  it("first reminder after 2 h, second after 24 h; each claimed once", async () => {
    const now = new Date("2026-10-28T12:00:00Z");
    db.order.findMany.mockResolvedValueOnce([{ id: 5, customerId: 9 }]).mockResolvedValueOnce([{ id: 6, customerId: 8 }]);
    db.order.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 }); // order 6 taken by another server
    expect(await sendConfirmReminders(now)).toBe(1);
    const [first, second] = db.order.findMany.mock.calls.map((c) => c[0].where);
    expect(first).toMatchObject({ confirmReminders: 0, confirmRequestedAt: { lte: new Date("2026-10-28T10:00:00Z") } });
    expect(second).toMatchObject({ confirmReminders: 1, confirmRequestedAt: { lte: new Date("2026-10-27T12:00:00Z") } });
    expect(n.notify).toHaveBeenCalledTimes(1);
    expect(n.notify).toHaveBeenCalledWith(9, expect.objectContaining({ title: "Подтвердите заказ №5", link: "/order/5" }));
  });

  it("never throws", async () => {
    db.order.findMany.mockRejectedValue(new Error("db down"));
    expect(await sendConfirmReminders()).toBe(0);
  });

  it("isAwaiting", () => {
    expect(isAwaiting({ confirmRequestedAt: new Date() })).toBe(true);
    expect(isAwaiting({ confirmRequestedAt: null })).toBe(false);
  });
});

describe("a cancelled order waits for nobody", () => {
  const at = new Date("2026-11-08T14:40:00Z");
  it("the flag left over from «На проверке» doesn't count once cancelled / placed", () => {
    for (const status of ["cancelled", "payment", "exported"]) {
      expect(waitingSince({ status, confirmRequestedAt: at })).toBeNull();
      expect(needsConfirm({ status, confirmRequestedAt: at, customerConfirmed: false })).toBe(false);
      expect(isAwaiting({ status, confirmRequestedAt: at })).toBe(false);
    }
  });
  it("still waiting while the order is active", () => {
    expect(waitingSince({ status: "consultation", confirmRequestedAt: at })).toBe(at);
    expect(needsConfirm({ status: "consultation", confirmRequestedAt: null, customerConfirmed: false })).toBe(true);
  });
});
