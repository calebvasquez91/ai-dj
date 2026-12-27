import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  internAccount: { findUnique: vi.fn() },
  internShift: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  feedbackDetail: { count: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { clockIn, loadClock } from "@/lib/internShiftServer";

const t0 = new Date("2026-12-28T10:00:00Z");
const later = (sec: number) => new Date(t0.getTime() + sec * 1000);
const shift = (activeSec: number) => ({ id: "s1", name: "Mika", startedAt: t0, lastBeatAt: t0, activeSec });

beforeEach(() => {
  db.internAccount.findUnique.mockReset().mockResolvedValue({ userId: "u1" });
  db.internShift.findUnique.mockReset().mockResolvedValue(shift(100));
  db.internShift.updateMany.mockReset().mockResolvedValue({ count: 1 });
  db.internShift.create.mockReset().mockResolvedValue({});
  db.feedbackDetail.count.mockReset().mockResolvedValue(0);
});

const closed = () => db.internShift.updateMany.mock.calls.some(([q]) => q.data.openKey === null);

describe("loadClock", () => {
  it("is off for an account that isn't an intern's, and before the tables exist", async () => {
    db.internAccount.findUnique.mockResolvedValue(null);
    expect(await loadClock("u1")).toEqual({ isIntern: false, shift: null });
    db.internAccount.findUnique.mockRejectedValue(Object.assign(new Error(), { code: "P2021" }));
    expect(await loadClock("u1")).toEqual({ isIntern: false, shift: null });
  });

  it("credits a heartbeat, and only looking adds nothing", async () => {
    expect((await loadClock("u1", { now: later(30) })).shift?.activeSec).toBe(100);
    expect((await loadClock("u1", { beat: true, now: later(30) })).shift?.activeSec).toBe(130);
  });

  it("doesn't count the same seconds twice when another tab's heartbeat got in first", async () => {
    db.internShift.updateMany.mockResolvedValue({ count: 0 });
    expect((await loadClock("u1", { beat: true, now: later(30) })).shift?.activeSec).toBe(100);
  });

  it("closes the shift only with both the 30 minutes and a report", async () => {
    db.feedbackDetail.count.mockResolvedValue(1);
    expect((await loadClock("u1")).shift?.reported).toBe(true); // reported early: still on the clock
    expect(closed()).toBe(false);
    db.internShift.findUnique.mockResolvedValue(shift(1800));
    db.feedbackDetail.count.mockResolvedValue(0);
    expect((await loadClock("u1")).shift).not.toBeNull(); // time served, no report
    expect(closed()).toBe(false);
    db.feedbackDetail.count.mockResolvedValue(1);
    expect((await loadClock("u1")).shift).toBeNull();
    expect(closed()).toBe(true);
  });
});

describe("clockIn", () => {
  it("leaves a shift that is already open alone", async () => {
    db.internShift.create.mockRejectedValue(Object.assign(new Error(), { code: "P2002" }));
    await expect(clockIn("u1", "Mika")).resolves.toBeUndefined();
  });
});
