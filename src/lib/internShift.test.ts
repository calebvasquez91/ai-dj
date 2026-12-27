import { describe, expect, it } from "vitest";
import { INTERN_NAMES, MAX_BEAT_CREDIT_SEC, SHIFT_MIN_SEC, ScreenTime, beatCredit, isInternName, mainFinding, reportIsDue, reportProblem, timeLeft } from "@/lib/internShift";

describe("the intern clock's rules", () => {
  const t0 = new Date("2026-12-28T10:00:00Z");
  const after = (sec: number) => new Date(t0.getTime() + sec * 1000);

  it("offers exactly the seven interns", () => {
    expect([...INTERN_NAMES]).toEqual(["Mika", "Katherine", "Jannah", "Marium", "Aminah", "Jordan", "Xavier"]);
    expect(isInternName("mika")).toBe(false);
  });

  it("credits the time on screen, never more than has passed, and nothing for nonsense", () => {
    expect(beatCredit(t0, after(30), 30)).toBe(30);
    expect(beatCredit(t0, after(85), 25)).toBe(25); // 25 s of use, then a minute in another app
    expect(beatCredit(t0, after(10), 30)).toBe(10); // a second tab already counted the rest
    expect(beatCredit(t0, after(3600), 3600)).toBe(MAX_BEAT_CREDIT_SEC);
    expect(beatCredit(t0, after(-5), 30)).toBe(0);
    for (const bad of [undefined, null, "30", NaN, Infinity, -5]) expect(beatCredit(t0, after(30), bad)).toBe(0);
  });

  it("adds up every stretch on screen, however short, and none of the time away", () => {
    const screen = new ScreenTime();
    let now = 0;
    let total = 0;
    screen.reset(now, true);
    for (let i = 0; i < 4; i++) {
      now += 25_000; // uses the app, then leaves it
      const s = screen.update(now, false);
      total += s;
      screen.sent(s);
      now += 60_000; // a minute away, then back
      expect(screen.update(now, true)).toBe(0);
    }
    expect(total).toBe(100);
  });

  it("carries the seconds of a failed heartbeat into the next, and doesn't count a sleeping laptop as use", () => {
    const screen = new ScreenTime();
    screen.reset(0, true);
    expect(screen.update(30_000, true)).toBe(30); // never got through
    const s = screen.update(60_000, true);
    expect(s).toBe(60);
    screen.sent(s);
    expect(screen.update(60_000 + 8 * 3600_000, true)).toBe(60);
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
