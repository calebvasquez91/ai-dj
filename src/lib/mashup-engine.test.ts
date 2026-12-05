import { describe, expect, it } from "vitest";
import { isMashupEligible, mashupDue, mashupReturnStartRatio, planMashup, MASHUP_MAX_TEMPO_DELTA, MASHUP_MIN_BARS, MASHUP_MAX_BARS, MASHUP_RETURN_BARS } from "./mashup-engine";
import { MAX_ACTIVE_PLAY_SEC } from "./mix-engine";
import type { TrackAnalysis } from "./audio-analysis";
import type { Track } from "@/types/music";

function makeTrack(id: string, durationSec = 240): Track {
  return { id, title: id, artist: "Test Artist", durationSec, addedAt: 0, source: "local", sourceUrl: `blob:${id}` };
}

function makeAnalysis(overrides: Partial<TrackAnalysis> = {}): TrackAnalysis {
  return {
    bpm: 128,
    bpmConfidence: 0.8,
    beatGridOffsetSec: 0.2,
    energyOnsetSec: 8,
    key: "A minor",
    keyConfidence: 0.6,
    camelotKey: "8A",
    breakdownAtSec: null,
    dropAtSec: null,
    buildDropPairs: [],
    waveformPeaks: [],
    fallback: false,
    ...overrides,
  };
}

describe("isMashupEligible", () => {
  it("is eligible for confident, harmonically compatible, close-tempo tracks", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 130, camelotKey: "8A" }) };
    expect(isMashupEligible(current, next)).toBe(true);
  });

  it("rejects a pair with low tempo confidence", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 130, camelotKey: "8A", bpmConfidence: 0.1 }) };
    expect(isMashupEligible(current, next)).toBe(false);
  });

  it("rejects a pair with low key confidence", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 130, camelotKey: "8A", keyConfidence: 0.05 }) };
    expect(isMashupEligible(current, next)).toBe(false);
  });

  it("rejects harmonically incompatible keys", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 130, camelotKey: "3B" }) };
    expect(isMashupEligible(current, next)).toBe(false);
  });

  it("rejects a tempo gap wider than MASHUP_MAX_TEMPO_DELTA", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 100, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 150, camelotKey: "8A" }) };
    expect(isMashupEligible(current, next)).toBe(false);
  });

  it("accepts a tempo gap right at the edge of MASHUP_MAX_TEMPO_DELTA", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 100, camelotKey: "8A" }) };
    const next = {
      track: makeTrack("b"),
      analysis: makeAnalysis({ bpm: 100 * (1 + MASHUP_MAX_TEMPO_DELTA - 0.02), camelotKey: "8A" }),
    };
    expect(isMashupEligible(current, next)).toBe(true);
  });
});

describe("planMashup", () => {
  it("returns null for an ineligible pair", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 128, camelotKey: "3B" }) };
    expect(planMashup(current, next)).toBeNull();
  });

  it("plans a bars count within the configured range", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const plan = planMashup(current, next);
    expect(plan).not.toBeNull();
    expect(plan!.barsCount).toBeGreaterThanOrEqual(MASHUP_MIN_BARS);
    expect(plan!.barsCount).toBeLessThanOrEqual(MASHUP_MAX_BARS);
    expect(plan!.durationSec).toBeGreaterThan(0);
  });

  it("uses a tempoRatio that brings the incoming track to the outgoing track's tempo", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 120, camelotKey: "8A" }) };
    const plan = planMashup(current, next);
    // next.bpm * tempoRatio should land on current.bpm
    expect(120 * plan!.tempoRatio).toBeCloseTo(128, 1);
  });

  it("applies zero pitch shift for identical keys", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    expect(planMashup(current, next)!.pitchSemitones).toBe(0);
  });

  it("applies zero pitch shift for a relative-major/minor pair (same number, different letter)", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8B" }) };
    expect(planMashup(current, next)!.pitchSemitones).toBe(0);
  });

  it("applies a mode-safe semitone shift for an adjacent-wheel, same-letter pair", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 128, camelotKey: "9A" }) };
    const plan = planMashup(current, next);
    expect(plan!.pitchSemitones).not.toBe(0);
    expect(Math.abs(plan!.pitchSemitones)).toBeLessThanOrEqual(6);
  });

  it("never defaults the incoming entry point to zero when an energy onset was detected", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = {
      track: makeTrack("b"),
      analysis: makeAnalysis({ bpm: 128, camelotKey: "8A", energyOnsetSec: 14.2 }),
    };
    expect(planMashup(current, next)!.entryOffsetSec).toBeGreaterThan(0);
  });

  it("snaps the entry point to the beat grid by default (quantize on)", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A", energyOnsetSec: 8 }) };
    expect(planMashup(current, next)!.entryOffsetSec).not.toBe(8);
  });

  it("uses the raw, unsnapped energy onset when quantize is off", () => {
    const current = { track: makeTrack("a"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) };
    const next = { track: makeTrack("b"), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A", energyOnsetSec: 8 }) };
    expect(planMashup(current, next, false)!.entryOffsetSec).toBe(8);
  });
});

describe("mashupDue", () => {
  it("starts when the mashup fits in what is left of a short song", () => {
    expect(mashupDue(100, 140, 24)).toBe(false);
    expect(mashupDue(116, 140, 24)).toBe(true);
  });

  it("starts before the active-play cap on a song that runs a little past it", () => {
    expect(mashupDue(MAX_ACTIVE_PLAY_SEC - 25, 190, 24)).toBe(false);
    expect(mashupDue(MAX_ACTIVE_PLAY_SEC - 24, 190, 24)).toBe(true);
  });

  it("leaves a much longer song to the cap, as before, unless its own end is near", () => {
    expect(mashupDue(MAX_ACTIVE_PLAY_SEC - 24, MAX_ACTIVE_PLAY_SEC + 49, 24)).toBe(false);
    expect(mashupDue(277, 300, 24)).toBe(true);
  });
});

describe("mashupReturnStartRatio", () => {
  it("gives the return at least MASHUP_RETURN_BARS bars, never more than half the mashup", () => {
    expect(mashupReturnStartRatio(MASHUP_MIN_BARS)).toBeCloseTo(0.5);
    expect(mashupReturnStartRatio(10)).toBeCloseTo(0.6);
    expect(mashupReturnStartRatio(MASHUP_MAX_BARS)).toBeCloseTo(0.7);
    for (let bars = MASHUP_MIN_BARS; bars <= MASHUP_MAX_BARS; bars++) expect((1 - mashupReturnStartRatio(bars)) * bars).toBeGreaterThanOrEqual(MASHUP_RETURN_BARS - 1e-9);
  });
});
