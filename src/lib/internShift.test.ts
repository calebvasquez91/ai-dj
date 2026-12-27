import { describe, expect, it } from "vitest";
import { INTERN_NAMES, MAX_BEAT_CREDIT_SEC, SHIFT_MIN_SEC, beatCredit, isInternName, reportIsDue, reportProblem, timeLeft } from "@/lib/internShift";

describe("the intern clock's rules", () => {
  const t0 = new Date("2026-12-28T10:00:00Z");
  const after = (sec: number) => new Date(t0.getTime() + sec * 1000);

  it("offers exactly the seven interns", () => {
    expect([...INTERN_NAMES]).toEqual(["Mika", "Katherine", "Jannah", "Marium", "Aminah", "Jordan", "Xavier"]);
    expect(isInternName("mika")).toBe(false);
  });

  it("credits the time between heartbeats, and nothing for time the app was closed or a clock that went back", () => {
    expect(beatCredit(t0, after(30))).toBe(30);
    expect(beatCredit(t0, after(MAX_BEAT_CREDIT_SEC))).toBe(MAX_BEAT_CREDIT_SEC);
    expect(beatCredit(t0, after(MAX_BEAT_CREDIT_SEC + 1))).toBe(0);
    expect(beatCredit(t0, after(3600))).toBe(0);
    expect(beatCredit(t0, after(-5))).toBe(0);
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
