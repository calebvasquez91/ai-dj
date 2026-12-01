import { describe, expect, it } from "vitest";
import {
  FRICTION_SEC,
  MAX_RATE,
  MAX_SLICE_SEC,
  MIN_RATE,
  MIN_RECORD_SEC,
  MIN_SLICE_SEC,
  SECONDS_PER_TURN,
  STOP_SPEED,
  angleDelta,
  extractSlice,
  MAX_SPEED,
  MIN_READING_DT,
  clampSpeed,
  freewheelSpeed,
  mixToMono,
  planSlice,
  smoothSpeed,
  speedReading,
  synthesizeRecord,
  wrapPosition,
} from "./scratchPlatter";

describe("angleDelta", () => {
  it("is the turn between two angles, the short way round", () => {
    expect(angleDelta(0, 0.5)).toBeCloseTo(0.5);
    expect(angleDelta(0.5, 0)).toBeCloseTo(-0.5);
    expect(angleDelta(Math.PI - 0.1, -Math.PI + 0.1)).toBeCloseTo(0.2); // across the +-PI seam, forwards
    expect(angleDelta(-Math.PI + 0.1, Math.PI - 0.1)).toBeCloseTo(-0.2); // and backwards
  });
});

describe("wrapPosition", () => {
  it("keeps a position on the record, going round past either end", () => {
    expect(wrapPosition(0.5, 1.8)).toBeCloseTo(0.5);
    expect(wrapPosition(2.0, 1.8)).toBeCloseTo(0.2);
    expect(wrapPosition(-0.3, 1.8)).toBeCloseTo(1.5);
    expect(wrapPosition(5, 0)).toBe(0);
  });
});

describe("planSlice: one move of the disc", () => {
  it("turning the disc at the speed of a record playing (one full turn in SECONDS_PER_TURN) plays the record at normal speed", () => {
    // a 60th of a turn takes a 60th of SECONDS_PER_TURN at that speed
    const { slice } = planSlice(0, (Math.PI * 2) / 60, SECONDS_PER_TURN / 60, 3);
    expect(slice!.rate).toBeCloseTo(1, 5);
  });

  it("turning forwards reads the record forwards, backwards reads it reversed", () => {
    expect(planSlice(1, 0.2, 0.016, 3).slice!.reversed).toBe(false);
    expect(planSlice(1, -0.2, 0.016, 3).slice!.reversed).toBe(true);
  });

  it("moves the needle by the turn, and wraps it round the end of the record", () => {
    const turn = (Math.PI * 2) / SECONDS_PER_TURN; // one second of record
    expect(planSlice(0.5, turn, 0.016, 3).nextPosSec).toBeCloseTo(1.5);
    expect(planSlice(2.5, turn, 0.016, 3).nextPosSec).toBeCloseTo(0.5);
    expect(planSlice(0.2, -turn, 0.016, 3).nextPosSec).toBeCloseTo(2.2);
  });

  it("turning faster plays faster (higher pitch): the rate follows the speed", () => {
    const slow = planSlice(0, 0.05, 0.016, 3).slice!.rate;
    const fast = planSlice(0, 0.5, 0.016, 3).slice!.rate;
    expect(fast).toBeGreaterThan(slow * 5);
  });

  it("plays nothing for a move too small to hear (the disc held still), but still moves the needle", () => {
    const tiny = ((MIN_RECORD_SEC * 0.5) / SECONDS_PER_TURN) * Math.PI * 2;
    const r = planSlice(1, tiny, 0.016, 3);
    expect(r.slice).toBeNull();
    expect(r.nextPosSec).toBeGreaterThan(1);
    expect(planSlice(1, 0, 0.016, 3).slice).toBeNull();
  });

  it("clamps the real time and the rate, and survives a bad dt or no record", () => {
    expect(planSlice(0, 0.3, 5, 3).slice!.realSec).toBe(MAX_SLICE_SEC);
    expect(planSlice(0, 0.3, 0, 3).slice!.realSec).toBe(MIN_SLICE_SEC);
    expect(planSlice(0, 0.3, NaN, 3).slice!.realSec).toBe(MIN_SLICE_SEC);
    expect(planSlice(0, 50, 0.004, 3).slice!.rate).toBe(MAX_RATE);
    expect(planSlice(0, 0.002, 0.06, 3).slice!.rate).toBe(MIN_RATE);
    expect(planSlice(0, 0.3, 0.016, 0)).toEqual({ nextPosSec: 0, slice: null });
  });

  it("never covers more record than the record has, however fast it is turned", () => {
    expect(planSlice(0, 100, 0.016, 1).slice!.recordSec).toBeLessThanOrEqual(1);
  });
});

describe("extractSlice", () => {
  const data = Float32Array.from({ length: 10 }, (_, i) => i + 1); // 1..10 at 10 Hz: one second of "record"

  it("reads the slice forwards from where it starts (no fade on a slice this short)", () => {
    expect(Array.from(extractSlice(data, 10, { fromSec: 0.2, recordSec: 0.4, reversed: false }))).toEqual([3, 4, 5, 6]);
  });

  it("reads a reversed slice backwards from its start, and wraps round the start of the record going backwards", () => {
    expect(Array.from(extractSlice(data, 10, { fromSec: 0.2, recordSec: 0.4, reversed: true }))).toEqual([3, 2, 1, 10]);
  });

  it("reads a reversed slice backwards from its start", () => {
    const fwd = extractSlice(Float32Array.from({ length: 4000 }, (_, i) => i / 4000), 4000, { fromSec: 0.5, recordSec: 0.1, reversed: false });
    const back = extractSlice(Float32Array.from({ length: 4000 }, (_, i) => i / 4000), 4000, { fromSec: 0.5, recordSec: 0.1, reversed: true });
    const mid = Math.floor(fwd.length / 2);
    expect(fwd[mid + 5]).toBeGreaterThan(fwd[mid]); // rising along the record
    expect(back[mid + 5]).toBeLessThan(back[mid]); // falling: read backwards
  });

  it("wraps round the end of the record, and the first and last milliseconds are faded in and out", () => {
    const ramp = Float32Array.from({ length: 1000 }, () => 1);
    const s = extractSlice(ramp, 1000, { fromSec: 0.95, recordSec: 0.1, reversed: false });
    expect(s).toHaveLength(100);
    expect(s[50]).toBe(1); // across the join the record is read on from its start
    expect(s[0]).toBe(0);
    expect(s[99]).toBe(0);
    expect(s[1]).toBeLessThan(1);
  });

  it("gives silence for an empty record", () => {
    expect(extractSlice(new Float32Array(0), 44100, { fromSec: 0, recordSec: 0.01, reversed: false }).every((v) => v === 0)).toBe(true);
  });
});

describe("the freewheeling disc", () => {
  it("slows down under friction and stops below STOP_SPEED", () => {
    const a = freewheelSpeed(10, 0.1);
    expect(a).toBeLessThan(10);
    expect(a).toBeGreaterThan(0);
    expect(freewheelSpeed(10, FRICTION_SEC)).toBeCloseTo(10 / Math.E, 3);
    expect(freewheelSpeed(STOP_SPEED * 0.9, 0.016)).toBe(0);
    expect(freewheelSpeed(-10, 0.1)).toBeLessThan(0); // backwards keeps its direction
    expect(freewheelSpeed(-10, 0.1)).toBeGreaterThan(-10);
  });

  it("smoothSpeed averages the readings so one jittery event does not decide the release speed", () => {
    expect(smoothSpeed(0, 10)).toBeCloseTo(4);
    expect(smoothSpeed(10, 10)).toBeCloseTo(10);
    expect(smoothSpeed(10, 0, 0.5)).toBeCloseTo(5);
  });
});

describe("speed readings", () => {
  it("reads a speed from a move, and nothing from a gap too short to tell", () => {
    expect(speedReading(0.3, 0.03)).toBeCloseTo(10);
    expect(speedReading(-0.3, 0.03)).toBeCloseTo(-10);
    expect(speedReading(0.3, MIN_READING_DT / 2)).toBeNull();
    expect(speedReading(0.3, 0)).toBeNull();
  });

  it("holds a speed to what a hand can do, either way", () => {
    expect(clampSpeed(12)).toBe(12);
    expect(clampSpeed(900)).toBe(MAX_SPEED);
    expect(clampSpeed(-900)).toBe(-MAX_SPEED);
  });
});

describe("mixToMono", () => {
  it("averages the channels, so a stereo sound is no louder than its channels", () => {
    const l = Float32Array.from([1, 0.5, -1]);
    const r = Float32Array.from([0, 0.5, 1]);
    expect(Array.from(mixToMono([l, r]))).toEqual([0.5, 0.5, 0]);
  });

  it("returns a copy of a mono sound, and an empty record for no channels", () => {
    const m = Float32Array.from([0.1, 0.2]);
    const copy = mixToMono([m]);
    expect(Array.from(copy)).toEqual([Math.fround(0.1), Math.fround(0.2)]);
    expect(copy).not.toBe(m);
    expect(mixToMono([])).toHaveLength(0);
  });

  it("is as long as the first channel, and does not read past a shorter one", () => {
    expect(mixToMono([Float32Array.from([1, 1, 1]), Float32Array.from([1])])).toHaveLength(3);
    expect(Array.from(mixToMono([Float32Array.from([1, 1]), Float32Array.from([1, 1, 1, 1])]))).toEqual([1, 1]);
  });
});

describe("the built-in record", () => {
  it("is one turn long, mono, in range, repeats the same way every time, and has sound to turn", () => {
    const a = synthesizeRecord(8000);
    expect(a).toHaveLength(Math.round(SECONDS_PER_TURN * 8000));
    expect(a.every((v) => Number.isFinite(v) && Math.abs(v) <= 1)).toBe(true);
    expect(Math.max(...a.map(Math.abs))).toBeGreaterThan(0.05);
    expect([...synthesizeRecord(8000).slice(0, 200)]).toEqual([...a.slice(0, 200)]);
  });
});
