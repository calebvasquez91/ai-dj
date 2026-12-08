import { describe, expect, it } from "vitest";
import {
  applySongMove,
  MID_DIP_DB,
  planSongMove,
  SONG_MOVE_LATE_SEC,
  SONG_MOVE_LEAD_SEC,
  SONG_MOVE_MIN_GAP_BARS,
  SWEEP_FROM_HZ,
  SWEEP_TO_HZ,
  type SongMoveContext,
  type SongMoveParam,
} from "./djSongMoves";
import { barsToSec, isOnBeat, nextBoundary } from "./djMoves";
import type { TrackAnalysis } from "./audio-analysis";

const BPM = 128;
const BEAT = 60 / BPM;
const BAR = BEAT * 4;

function analysis(over: Partial<TrackAnalysis> = {}): TrackAnalysis {
  return {
    bpm: BPM,
    bpmConfidence: 0.9,
    beatGridOffsetSec: 0.2,
    energyOnsetSec: 0,
    key: null,
    keyConfidence: 0,
    camelotKey: null,
    breakdownAtSec: null,
    dropAtSec: 70,
    buildDropPairs: [
      { buildAtSec: 60, dropAtSec: 70 },
      { buildAtSec: 130, dropAtSec: 140 },
    ],
    waveformPeaks: Array.from({ length: 400 }, () => 0.8),
    fallback: false,
    ...over,
  };
}

const drop = (a: TrackAnalysis, i: number) => nextBoundary(a, a.buildDropPairs[i].dropAtSec - 1e-3, "bar")!;
const ctx = (over: Partial<SongMoveContext> = {}): SongMoveContext => ({ analysis: analysis(), durationSec: 240, currentTimeSec: 0, lastMoveAtSec: null, ...over });

describe("planSongMove", () => {
  const a = analysis();

  it("sweeps the filter up into the first drop, starting two bars before it on a bar line", () => {
    const dropSec = drop(a, 0);
    const move = planSongMove(ctx({ currentTimeSec: dropSec - 2 * BAR - 0.2 }))!;
    expect(move.kind).toBe("filter-sweep-into-drop");
    expect(move.pairIndex).toBe(0);
    expect(move.dropSec).toBeCloseTo(dropSec, 6);
    expect(move.startSec).toBeCloseTo(dropSec - 2 * BAR, 6);
    expect(isOnBeat(a, move.startSec)).toBe(true);
    expect(move.fromHz).toBe(SWEEP_FROM_HZ);
    expect(move.toHz).toBe(SWEEP_TO_HZ);
    expect(move.reason).toMatch(/128 BPM, drop in 2 bars/);
  });

  it("dips the mids for the bar before the next drop", () => {
    const dropSec = drop(a, 1);
    const move = planSongMove(ctx({ currentTimeSec: dropSec - BAR - 0.2 }))!;
    expect(move.kind).toBe("mid-dip-into-drop");
    expect(move.pairIndex).toBe(1);
    expect(move.startSec).toBeCloseTo(dropSec - BAR, 6);
    expect(move.midDb).toBe(MID_DIP_DB);
    expect(move.rampSec).toBeCloseTo(BEAT, 6);
  });

  it("shortens the sweep to one bar when that is all the build has left", () => {
    const dropSec = drop(a, 0);
    const move = planSongMove(ctx({ currentTimeSec: dropSec - BAR - 0.2 }))!;
    expect(move.kind).toBe("filter-sweep-into-drop");
    expect(move.startSec).toBeCloseTo(dropSec - BAR, 6);
  });

  it("waits until the move is about to begin: the filter type cannot be put on the audio clock", () => {
    const dropSec = drop(a, 0);
    expect(planSongMove(ctx({ currentTimeSec: dropSec - 2 * BAR - SONG_MOVE_LEAD_SEC - 0.5 }))).toBeNull();
    expect(planSongMove(ctx({ currentTimeSec: dropSec - 4 * BAR }))).toBeNull();
  });

  it("still starts a move that is a little late (a background tab ticks about once a second), with its original start", () => {
    const dropSec = drop(a, 0);
    const move = planSongMove(ctx({ currentTimeSec: dropSec - 2 * BAR + SONG_MOVE_LATE_SEC - 0.1 }))!;
    expect(move.kind).toBe("filter-sweep-into-drop");
    expect(move.startSec).toBeCloseTo(dropSec - 2 * BAR, 6);
  });

  it("falls back to a one-bar sweep when the two-bar start is too far gone, waits for that one's start, and never plans after the drop", () => {
    const dropSec = drop(a, 0);
    const missed = dropSec - 2 * BAR + SONG_MOVE_LATE_SEC + 0.2;
    expect(planSongMove(ctx({ currentTimeSec: missed }))).toBeNull(); // the one-bar start (a bar before the drop) is still more than the lead away
    const move = planSongMove(ctx({ currentTimeSec: dropSec - BAR - 0.3 }))!;
    expect(move.startSec).toBeCloseTo(dropSec - BAR, 6);
    expect(planSongMove(ctx({ currentTimeSec: dropSec + 0.1 }))).toBeNull();
    expect(planSongMove(ctx({ currentTimeSec: dropSec - 0.05 }))).toBeNull(); // too close to the drop to do anything
  });

  it("keeps eight bars between moves", () => {
    const dropSec = drop(a, 0);
    const now = dropSec - 2 * BAR - 0.2;
    expect(planSongMove(ctx({ currentTimeSec: now, lastMoveAtSec: now - barsToSec(SONG_MOVE_MIN_GAP_BARS - 1, BPM) }))).toBeNull();
    expect(planSongMove(ctx({ currentTimeSec: now, lastMoveAtSec: now - barsToSec(SONG_MOVE_MIN_GAP_BARS + 1, BPM) }))).not.toBeNull();
  });

  it("plans nothing without a drop, outside the tempo range, or without a real analysis", () => {
    const dropSec = drop(a, 0);
    const now = dropSec - 2 * BAR - 0.2;
    expect(planSongMove(ctx({ analysis: analysis({ buildDropPairs: [] }), currentTimeSec: now }))).toBeNull();
    expect(planSongMove(ctx({ analysis: analysis({ bpm: 60 }), currentTimeSec: now }))).toBeNull();
    expect(planSongMove(ctx({ analysis: analysis({ fallback: true }), currentTimeSec: now }))).toBeNull();
  });
});

/** An AudioParam stand-in that writes down what it is told. */
function recorder(value = 0) {
  const calls: Array<{ call: string; value?: number; at: number }> = [];
  const param: SongMoveParam = {
    value,
    cancelScheduledValues: (t) => void calls.push({ call: "cancel", at: t }),
    setValueAtTime: (v, t) => void calls.push({ call: "set", value: v, at: t }),
    linearRampToValueAtTime: (v, t) => void calls.push({ call: "linear", value: v, at: t }),
    exponentialRampToValueAtTime: (v, t) => void calls.push({ call: "exp", value: v, at: t }),
  };
  return { param, calls };
}

describe("applySongMove", () => {
  it("sweeps the high-pass up and lets go on the drop, with the filter neutral until the sweep begins", () => {
    const a = analysis();
    const dropSec = drop(a, 0);
    const move = planSongMove(ctx({ currentTimeSec: dropSec - 2 * BAR - 0.2 }))!;
    const filter = recorder();
    const mid = recorder();
    const types: string[] = [];
    const ends = applySongMove({ filterFrequency: filter.param, setFilterType: (t) => types.push(t), midGain: mid.param }, move, 10.2, 10.2 + 2 * BAR, 10);
    expect(types).toEqual(["highpass"]);
    expect(filter.calls[0]).toEqual({ call: "cancel", at: 10 });
    expect(filter.calls[1]).toEqual({ call: "set", value: SWEEP_FROM_HZ, at: 10 }); // at 20 Hz from the moment the type changes
    expect(filter.calls.find((c) => c.call === "exp")).toEqual({ call: "exp", value: SWEEP_TO_HZ, at: 10.2 + 2 * BAR });
    expect(filter.calls[filter.calls.length - 1]).toMatchObject({ call: "set", value: SWEEP_FROM_HZ });
    expect(filter.calls[filter.calls.length - 1].at).toBeGreaterThan(10.2 + 2 * BAR);
    expect(ends).toBeGreaterThan(10.2 + 2 * BAR);
    expect(mid.calls).toHaveLength(0); // a sweep leaves the mids alone
  });

  it("dips the mids over a beat, holds, and brings them back on the drop", () => {
    const a = analysis();
    const dropSec = drop(a, 1);
    const move = planSongMove(ctx({ currentTimeSec: dropSec - BAR - 0.2 }))!;
    const filter = recorder();
    const mid = recorder(0);
    const types: string[] = [];
    const ends = applySongMove({ filterFrequency: filter.param, setFilterType: (t) => types.push(t), midGain: mid.param }, move, 20.2, 20.2 + BAR, 20);
    expect(types).toEqual([]);
    expect(filter.calls).toHaveLength(0); // a dip leaves the filter alone
    expect(mid.calls.find((c) => c.call === "linear" && c.value === MID_DIP_DB)?.at).toBeCloseTo(20.2 + BEAT, 6);
    const back = mid.calls.filter((c) => c.call === "linear" && c.value === 0);
    expect(back).toHaveLength(1);
    expect(back[0].at).toBeCloseTo(20.2 + BAR + BEAT, 6); // a beat back from the drop, as it was a beat down
    expect(ends).toBeCloseTo(back[0].at, 6);
  });

  it("never starts before now", () => {
    const a = analysis();
    const move = planSongMove(ctx({ currentTimeSec: drop(a, 1) - BAR - 0.2 }))!;
    const mid = recorder(0);
    applySongMove({ filterFrequency: recorder().param, setFilterType: () => {}, midGain: mid.param }, move, 5, 5 + BAR, 5.4);
    expect(mid.calls.find((c) => c.call === "set")?.at).toBe(5.4);
  });
});
