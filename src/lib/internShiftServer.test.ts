import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  internAccount: { findUnique: vi.fn() },
  internShift: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { clockIn, loadClock } from "@/lib/internShiftServer";

const t0 = new Date("2026-12-28T10:00:00Z");
const later = (sec: number) => new Date(t0.getTime() + sec * 1000);
const shift = (activeSec: number, finding: string | null = null) => ({ id: "s1", name: "Mika", startedAt: t0, lastBeatAt: t0, activeSec, finding, totalsJson: null });
const beat = (total: number) => ({ source: "phone", total });

beforeEach(() => {
  db.internAccount.findUnique.mockReset().mockResolvedValue({ userId: "u1" });
  db.internShift.findUnique.mockReset().mockResolvedValue(shift(100));
  db.internShift.findMany.mockReset().mockResolvedValue([]);
  db.internShift.updateMany.mockReset().mockResolvedValue({ count: 1 });
  db.internShift.create.mockReset().mockResolvedValue({});
});

const closed = () => db.internShift.updateMany.mock.calls.some(([q]) => q.data.openKey === null);

describe("loadClock", () => {
  it("is off for an account that isn't an intern's, and before the tables exist", async () => {
    db.internAccount.findUnique.mockResolvedValue(null);
    expect(await loadClock("u1", "Mika")).toEqual({ isIntern: false, shift: null, onClock: [] });
    db.internAccount.findUnique.mockRejectedValue(Object.assign(new Error(), { code: "P2021" }));
    expect(await loadClock("u1", "Mika")).toEqual({ isIntern: false, shift: null, onClock: [] });
  });

  it("credits a heartbeat, and only looking adds nothing", async () => {
    expect((await loadClock("u1", "Mika", { now: later(30) })).shift?.activeSec).toBe(100);
    expect((await loadClock("u1", "Mika", { beat: beat(30), now: later(30) })).shift?.activeSec).toBe(130);
    expect((await loadClock("u1", "Mika", { beat: beat(30), now: later(5) })).shift?.activeSec).toBe(105);
  });

  it("doesn't count the same seconds twice when another tab's heartbeat got in first", async () => {
    db.internShift.updateMany.mockResolvedValueOnce({ count: 0 });
    db.internShift.findUnique.mockResolvedValueOnce(shift(100)).mockResolvedValue({ ...shift(128), lastBeatAt: later(28) });
    expect((await loadClock("u1", "Mika", { beat: beat(30), now: later(30) })).shift?.activeSec).toBe(130); // 28 from the other, 2 from this
  });

  it("closes the shift only with both the 30 minutes and a report", async () => {
    db.internShift.findUnique.mockResolvedValue(shift(100, "issue"));
    expect((await loadClock("u1", "Mika")).shift?.reported).toBe(true); // reported early: still on the clock
    expect(closed()).toBe(false);
    db.internShift.findUnique.mockResolvedValue(shift(1800));
    expect((await loadClock("u1", "Mika")).shift).not.toBeNull(); // time served, no report
    expect(closed()).toBe(false);
    db.internShift.findUnique.mockResolvedValue(shift(1800, "none"));
    expect((await loadClock("u1", "Mika")).shift).toBeNull();
    expect(closed()).toBe(true);
  });
});

describe("interns sharing an account", () => {
  it("keeps each name's shift apart, and knows of none without a name", async () => {
    await loadClock("u1", "Jordan");
    expect(db.internShift.findUnique).toHaveBeenLastCalledWith({ where: { openKey: "u1:Jordan" } });
    db.internShift.findUnique.mockClear();
    db.internShift.findMany.mockResolvedValue([{ name: "Mika" }]);
    expect(await loadClock("u1", null)).toEqual({ isIntern: true, shift: null, onClock: ["Mika"] });
    expect(db.internShift.findUnique).not.toHaveBeenCalled();
    await clockIn("u1", "Xavier");
    expect(db.internShift.create).toHaveBeenCalledWith({ data: { userId: "u1", name: "Xavier", openKey: "u1:Xavier" } });
  });
});

describe("clockIn", () => {
  it("says whether it started a shift, and leaves one that is already open alone", async () => {
    expect(await clockIn("u1", "Mika")).toBe(true);
    db.internShift.create.mockRejectedValue(Object.assign(new Error(), { code: "P2002" }));
    await expect(clockIn("u1", "Mika")).resolves.toBe(false);
  });
});
