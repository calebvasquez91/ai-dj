import { describe, expect, it } from "vitest";
import {
  bandTarget,
  clampBoardDb,
  describeTouch,
  EQ_BOARD_MAX_DB,
  EQ_BOARD_MIN_DB,
  EQ_HANDOFF_BARS,
  EQ_KILL_DB,
  FLAT_EQ,
  handoffActive,
  handoffBarsLeft,
  handoffMs,
  isFlat,
  type EqBoardValues,
} from "./eqBoard";

const board = (over: Partial<EqBoardValues> = {}): EqBoardValues => ({
  values: { ...FLAT_EQ.values, ...over.values },
  kills: { ...FLAT_EQ.kills, ...over.kills },
});

describe("what a band is set to", () => {
  it("is the knob, kept inside its range", () => {
    expect(bandTarget(board({ values: { low: -6, mid: 0, high: 0 } }), "low")).toBe(-6);
    expect(clampBoardDb(-99)).toBe(EQ_BOARD_MIN_DB);
    expect(clampBoardDb(99)).toBe(EQ_BOARD_MAX_DB);
    expect(clampBoardDb(Number.NaN)).toBe(0);
  });
  it("is the kill level when the band is killed, whatever the knob says", () => {
    expect(bandTarget(board({ values: { low: 3, mid: 0, high: 0 }, kills: { low: true, mid: false, high: false } }), "low")).toBe(EQ_KILL_DB);
    expect(bandTarget(board({ kills: { low: true, mid: false, high: false } }), "mid")).toBe(0);
  });
  it("knows a flat board", () => {
    expect(isFlat(FLAT_EQ)).toBe(true);
    expect(isFlat(board({ values: { low: 0, mid: 1, high: 0 } }))).toBe(false);
    expect(isFlat(board({ kills: { low: false, mid: false, high: true } }))).toBe(false);
  });
});

describe("who has the EQ", () => {
  const now = 1_000_000;
  it("lasts eight bars of the song's own tempo", () => {
    expect(handoffMs(120)).toBeCloseTo(EQ_HANDOFF_BARS * 2000, 6);
    expect(handoffMs(60)).toBeCloseTo(EQ_HANDOFF_BARS * 4000, 6);
    expect(handoffMs(null)).toBe(handoffMs(120));
    expect(handoffMs(0)).toBe(handoffMs(120));
  });
  it("belongs to the DJ until the listener touches the board", () => {
    expect(handoffActive(null, now, 120)).toBe(false);
  });
  it("belongs to the listener until the hand-off is over, then goes back to the DJ", () => {
    expect(handoffActive(now - 1000, now, 120)).toBe(true);
    expect(handoffActive(now - handoffMs(120) + 1, now, 120)).toBe(true);
    expect(handoffActive(now - handoffMs(120), now, 120)).toBe(false);
  });
  it("says how many bars are left, rounded up, and 0 when the DJ has it", () => {
    expect(handoffBarsLeft(now, now, 120)).toBe(EQ_HANDOFF_BARS);
    expect(handoffBarsLeft(now - 2500, now, 120)).toBe(EQ_HANDOFF_BARS - 1);
    expect(handoffBarsLeft(now - 100_000, now, 120)).toBe(0);
    expect(handoffBarsLeft(null, now, 120)).toBe(0);
  });
});

describe("describeTouch", () => {
  it("names the band and what was done", () => {
    expect(describeTouch("low", -12, false)).toBe("You moved the low to -12 dB");
    expect(describeTouch("high", 4, false)).toBe("You moved the high to +4 dB");
    expect(describeTouch("mid", 0, false)).toBe("You put the mid back to flat");
    expect(describeTouch("low", -12, true)).toBe("You killed the low");
  });
});
