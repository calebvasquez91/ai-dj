import { describe, expect, it } from "vitest";
import { INTERN_NAMES, MAX_BEAT_CREDIT_SEC, SHIFT_MIN_SEC, ScreenTime, beatCredit, isInternName, mainFinding, parseBeat, readTotals, reportIsDue, reportProblem, timeLeft } from "@/lib/internShift";

describe("the intern clock's rules", () => {
  const t0 = new Date("2026-12-28T10:00:00Z");
  const after = (sec: number) => new Date(t0.getTime() + sec * 1000);

  it("offers exactly the seven interns", () => {
    expect([...INTERN_NAMES]).toEqual(["Mika", "Katherine", "Jannah", "Marium", "Aminah", "Jordan", "Xavier"]);
    expect(isInternName("mika")).toBe(false);
  });

  /** A server that hears each beat [seconds since the start, page, its total] and adds up the credit. */
  const run = (beats: [number, string, number][]) => {
    let shift = { lastBeatAt: t0, totalsJson: null as string | null };
    let sum = 0;
    for (const [at, source, total] of beats) {
      const { credit, totals } = beatCredit(shift, after(at), { source, total });
      sum += credit;
      shift = { lastBeatAt: after(at), totalsJson: JSON.stringify(totals) };
    }
    return sum;
  };

  it("credits a page's new time on screen, never more than has passed", () => {
    expect(run([[30, "phone", 30], [60, "phone", 60]])).toBe(60);
    expect(run([[25, "phone", 25], [85, "phone", 25], [110, "phone", 50]])).toBe(50); // a minute in another app in between
    expect(run([[3600, "phone", 3600]])).toBe(MAX_BEAT_CREDIT_SEC);
    expect(run([[30, "phone", 30], [20, "phone", 40]])).toBe(30); // a clock that went back
  });

  it("counts a beat whose answer was lost once, and makes up for one that never arrived", () => {
    // Leaves after 25 s; the server hears it, the phone never hears back. It says 25 again on return, a minute later.
    expect(run([[25, "phone", 25], [85, "phone", 25], [110, "phone", 50], [170, "phone", 50]])).toBe(50);
    expect(run([[60, "phone", 60]])).toBe(60); // the one at 30 got lost
    expect(run([[60, "phone", 60], [61, "phone", 30], [91, "phone", 90]])).toBe(90); // an old one turning up late
  });

  it("keeps two pages apart without running faster than time", () => {
    expect(run([[30, "laptop", 30], [31, "phone", 30], [60, "laptop", 60], [61, "phone", 60]])).toBe(61); // both on screen at once
    expect(run([[30, "laptop", 30], [90, "phone", 40], [120, "laptop", 60]])).toBe(100); // one after the other
  });

  it("gives nothing for a beat that makes no sense, and reads what it kept leniently", () => {
    for (const bad of [undefined, null, "30", {}, { source: "abcdefgh", total: "30" }, { source: "abcdefgh", total: -1 }, { source: "abcdefgh", total: NaN }, { source: "A b", total: 3 }]) expect(parseBeat(bad)).toBeNull();
    expect(parseBeat({ source: "abcdefgh12", total: 30.9 })).toEqual({ source: "abcdefgh12", total: 30 });
    expect(beatCredit({ lastBeatAt: t0, totalsJson: null }, after(30), null).credit).toBe(0);
    expect(beatCredit({ lastBeatAt: t0, totalsJson: "not json" }, after(30), { source: "phone", total: 30 }).credit).toBe(30);
    expect(readTotals('[["a",1],["b"],3]')).toEqual([["a", 1]]);
    let totalsJson: string | null = null;
    for (let i = 0; i < 80; i++) totalsJson = JSON.stringify(beatCredit({ lastBeatAt: t0, totalsJson }, after(1), { source: `page${i}`, total: 1 }).totals);
    expect(readTotals(totalsJson)).toHaveLength(50);
  });

  it("adds up every stretch on screen, however short, and none of the time away", () => {
    const screen = new ScreenTime();
    let now = 0;
    screen.reset(now, true);
    for (let i = 1; i <= 4; i++) {
      now += 25_000; // uses the app, then leaves it
      expect(screen.update(now, false)).toBe(25 * i);
      now += 60_000; // a minute away, then back
      expect(screen.update(now, true)).toBe(25 * i);
    }
    expect(screen.update(now + 8 * 3600_000, true)).toBe(160); // a laptop that slept isn't use
  });

  it("remembers a shift by the report that most needs attention", () => {
    expect(mainFinding(null, "none")).toBe("none");
    expect(mainFinding("issue", "none")).toBe("issue");
    expect(mainFinding("none", "improvement")).toBe("improvement");
  });

  it("owes a report only after 30 minutes, and only until one is sent", () => {
    expect(SHIFT_MIN_SEC).toBe(1800);
    expect(reportIsDue(null)).toBe(false);
    expect(reportIsDue({ activeSec: 1799, reported: false })).toBe(false);
    expect(reportIsDue({ activeSec: 1800, reported: false })).toBe(true);
    expect(reportIsDue({ activeSec: 1800, reported: true })).toBe(false);
  });

  it("wants a finding and some words, also when nothing was wrong", () => {
    expect(reportProblem(null, "The skip button does nothing")).toMatch(/Choose/);
    expect(reportProblem("issue", "   short      ")).toMatch(/Describe/);
    expect(reportProblem("none", "")).toMatch(/checked/);
    expect(reportProblem("none", "Checked search and playlists")).toBeNull();
  });

  it("counts down to 0:00 and no further", () => {
    expect(timeLeft(0)).toBe("30:00");
    expect(timeLeft(1795)).toBe("0:05");
    expect(timeLeft(4000)).toBe("0:00");
  });
});
