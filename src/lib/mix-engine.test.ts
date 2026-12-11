import { describe, expect, it } from "vitest";
import {
  AUTO_CHECK_SEC,
  AUTO_DJ_OFF_FADE_SEC,
  MAX_ACTIVE_PLAY_SEC,
  MAX_OVERLAP_SEC,
  MIN_OVERLAP_SEC,
  brakeGainCurves,
  camelotCompatibility,
  chooseTransition,
  chooseTransitionWithBreakdown,
  equalPowerCurves,
  equalPowerGains,
  mashupGainCurves,
  naturalEndDue,
  QUICK_OUT_CATEGORIES,
  quickOutCurves,
  overlapSecFor,
  planTransition,
  quickOutGains,
  spinUpGainCurves,
  stutterGateCurves,
} from "./mix-engine";
import { transitions } from "@/data/transitions";
import type { TrackAnalysis } from "./audio-analysis";
import type { Track } from "@/types/music";

function makeTrack(id: string, durationSec: number): Track {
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

describe("planTransition", () => {
  it("picks a tempo-synced blend/eq-filter transition for close-BPM house/techno tracks", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 129 }) },
      genreHint: "techno",
    });
    expect(plan.tempoSync).toBe(true);
    expect(["blend", "eq-filter"]).toContain(plan.category);
    expect(plan.windowBeats).toBeCloseTo(4); // one bar of overlap
  });

  it("picks a tempo-insensitive, hip-hop-flavored transition for far-apart BPMs with a hip-hop persona", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 100 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 137 }) },
      genreHint: "hip-hop",
    });
    expect(plan.tempoSync).toBe(false);
    // "cut" (specifically Hard Cut) is disabled by user preference — see
    // data/transitions.ts — so a mismatched-tempo hip-hop pair should land
    // on some other tempo-insensitive, genre-appropriate technique instead.
    expect(["cut", "scratch", "tag-sample", "word-play"]).toContain(plan.category);
  });

  it("never defaults the incoming entry point to zero when an energy onset was detected", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128, energyOnsetSec: 12.4 }) },
      genreHint: "house",
    });
    expect(plan.incomingEntryOffsetSec).not.toBe(0);
    expect(plan.incomingEntryOffsetSec).toBeGreaterThan(5);
  });

  it("snaps the incoming entry point to the next track's own beat grid", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: {
        track: makeTrack("b", 240),
        analysis: makeAnalysis({ bpm: 120, beatGridOffsetSec: 0.5, energyOnsetSec: 10.1 }),
      },
      genreHint: "house",
    });
    const beatLenSec = 60 / 120;
    const beatsFromOffset = (plan.incomingEntryOffsetSec - 0.5) / beatLenSec;
    expect(Math.abs(beatsFromOffset - Math.round(beatsFromOffset))).toBeLessThan(1e-6);
  });

  it("uses the raw, unsnapped energy onset when quantize is off — no phase-lock nudge either", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: {
        track: makeTrack("b", 240),
        analysis: makeAnalysis({ bpm: 120, beatGridOffsetSec: 0.5, energyOnsetSec: 10.1 }),
      },
      genreHint: "house",
      currentElapsedSec: 37.3,
      quantize: false,
    });
    expect(plan.incomingEntryOffsetSec).toBe(10.1);
  });

  it("clamps the incoming entry point so it never lands too close to the track's end", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: {
        track: makeTrack("b", 30),
        analysis: makeAnalysis({ bpm: 128, energyOnsetSec: 28 }),
      },
      genreHint: "house",
    });
    expect(plan.incomingEntryOffsetSec).toBeLessThanOrEqual(27);
  });

  it("still derives the window from BPM (not a flat constant) even in a low-confidence fallback scenario", () => {
    const slow = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 100, fallback: true, bpmConfidence: 0 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 100, fallback: true, bpmConfidence: 0 }) },
      genreHint: "house",
    });
    const fast = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 175, fallback: true, bpmConfidence: 0 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 175, fallback: true, bpmConfidence: 0 }) },
      genreHint: "house",
    });
    expect(slow.windowSec).not.toBe(fast.windowSec);
    expect(slow.windowBeats).toBe(fast.windowBeats);
  });

  it("respects an explicit duration override while still picking a real transition style", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128 }) },
      genreHint: "techno",
      overrideSec: 12,
    });
    expect(plan.windowSec).toBe(12);
    expect(plan.transitionId).not.toBe("");
  });

  it("produces a non-empty rationale mentioning the chosen transition", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128 }) },
      genreHint: "techno",
    });
    expect(plan.rationale.length).toBeGreaterThan(0);
  });

  it("never floors a short/tempo-insensitive transition's window at the multi-second blend minimum", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 100 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 137 }) },
      genreHint: "hip-hop",
    });
    expect(plan.tempoSync).toBe(false);
    expect(plan.windowSec).toBeLessThan(3);
  });

  it("respects an explicit crossfade override even for a cut-category pick", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 100 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 137 }) },
      genreHint: "hip-hop",
      overrideSec: 10,
    });
    expect(plan.windowSec).toBe(10);
  });

  it("phase-locks the incoming entry point to the outgoing track's current beat position when currentElapsedSec is given", () => {
    const current = { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128, beatGridOffsetSec: 0 }) };
    const next = {
      track: makeTrack("b", 240),
      analysis: makeAnalysis({ bpm: 128, beatGridOffsetSec: 0, energyOnsetSec: 16 }),
    };
    // 128 BPM beat length is 60/128 = 0.46875s. Elapsed 10.234375s is
    // exactly 1/4 of a beat (0.1171875s) past a beat boundary.
    const beatLenSec = 60 / 128;
    const fromPhaseSec = beatLenSec / 4;
    const withoutPhase = planTransition({ current, next });
    const withPhase = planTransition({ current, next, currentElapsedSec: 22 * beatLenSec + fromPhaseSec });
    expect(withPhase.incomingEntryOffsetSec - withoutPhase.incomingEntryOffsetSec).toBeCloseTo(
      fromPhaseSec,
      5
    );
  });

  it("does not shift the entry point when the outgoing track's elapsed time lands exactly on a beat", () => {
    const current = { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128, beatGridOffsetSec: 0 }) };
    const next = {
      track: makeTrack("b", 240),
      analysis: makeAnalysis({ bpm: 128, beatGridOffsetSec: 0, energyOnsetSec: 16 }),
    };
    const beatLenSec = 60 / 128;
    const withoutPhase = planTransition({ current, next });
    const withPhase = planTransition({ current, next, currentElapsedSec: 30 * beatLenSec });
    expect(withPhase.incomingEntryOffsetSec).toBeCloseTo(withoutPhase.incomingEntryOffsetSec, 5);
  });
});

describe("MAX_ACTIVE_PLAY_SEC", () => {
  it("caps active playback well under a typical track length", () => {
    expect(MAX_ACTIVE_PLAY_SEC).toBeGreaterThan(60);
    expect(MAX_ACTIVE_PLAY_SEC).toBeLessThan(240);
  });
});

describe("brakeGainCurves", () => {
  it("holds the outgoing deck at full volume and the incoming deck silent until the drop point", () => {
    const { outCurve, inCurve } = brakeGainCurves(20, 0.75);
    expect(outCurve[0]).toBe(1);
    expect(inCurve[0]).toBe(0);
    expect(outCurve[10]).toBe(1); // 10/19 ≈ 0.53, still before the 0.75 drop point
    expect(inCurve[10]).toBe(0);
  });

  it("crossfades to the incoming deck by the end of the curve", () => {
    const { outCurve, inCurve } = brakeGainCurves(20, 0.75);
    expect(outCurve[19]).toBeCloseTo(0, 5);
    expect(inCurve[19]).toBeCloseTo(1, 5);
  });
});

describe("camelotCompatibility", () => {
  it("scores identical keys highest", () => {
    expect(camelotCompatibility("8A", "8A")).toBe(2);
  });

  it("scores relative major/minor and adjacent-wheel keys as compatible", () => {
    expect(camelotCompatibility("8A", "8B")).toBe(1);
    expect(camelotCompatibility("8A", "9A")).toBe(1);
    expect(camelotCompatibility("8A", "7A")).toBe(1);
  });

  it("scores unrelated keys as incompatible", () => {
    expect(camelotCompatibility("8A", "2B")).toBe(0);
  });

  it("returns 0 for missing or malformed codes", () => {
    expect(camelotCompatibility(null, "8A")).toBe(0);
    expect(camelotCompatibility("8A", null)).toBe(0);
    expect(camelotCompatibility("bogus", "8A")).toBe(0);
  });
});

describe("planTransition — harmonic mixing", () => {
  it("mentions matching keys in the rationale when both are confidently known", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128 }) },
      genreHint: "house",
    });
    expect(plan.rationale).toContain("Same key.");
  });

  it("omits the harmonic note when key confidence is too low to trust", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128, keyConfidence: 0.05 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128, keyConfidence: 0.05 }) },
      genreHint: "house",
    });
    expect(plan.rationale).not.toMatch(/harmonically compatible|same key/i);
  });
});

describe("planTransition — Double Drop", () => {
  it("times the incoming track's drop to land at the end of the transition window", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 140 }) },
      next: {
        track: makeTrack("b", 240),
        analysis: makeAnalysis({ bpm: 140, beatGridOffsetSec: 0, dropAtSec: 45 }),
      },
      genreHint: "dubstep",
    });
    expect(plan.category).toBe("drop");
    // Neither track has a Hot Cue drop (no buildDropPairs) — this should
    // fall back to "double-drop" using the raw dropAtSec, not "drop-swap".
    expect(plan.transitionId).toBe("double-drop");
    const expectedEntry = 45 - plan.windowSec;
    expect(plan.incomingEntryOffsetSec).toBeGreaterThan(expectedEntry - 1);
    expect(plan.incomingEntryOffsetSec).toBeLessThanOrEqual(expectedEntry + 1);
  });

  it("targets a structurally-estimated drop when the incoming track has no real drop detection at all (e.g. a YouTube track)", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 140 }) },
      next: {
        track: makeTrack("b", 200), // no dropAtSec, no buildDropPairs, waveformPeaks: [] (makeAnalysis default)
        analysis: makeAnalysis({ bpm: 140, beatGridOffsetSec: 0 }),
      },
      genreHint: "dubstep",
    });
    expect(plan.category).toBe("drop");
    const estimatedDrop = 200 * 0.3; // structural-estimate.ts's ESTIMATED_DROP_FRACTION
    const expectedEntry = estimatedDrop - plan.windowSec;
    expect(plan.incomingEntryOffsetSec).toBeGreaterThan(expectedEntry - 1);
    expect(plan.incomingEntryOffsetSec).toBeLessThanOrEqual(expectedEntry + 1);
  });
});

describe("planTransition — Drop Swap (Hot Cue-aware Double Drop)", () => {
  it("picks Drop Swap over Double Drop when both decks have a confirmed Hot Cue drop placed", () => {
    const plan = planTransition({
      current: {
        track: makeTrack("a", 240),
        analysis: makeAnalysis({ bpm: 140, beatGridOffsetSec: 0, buildDropPairs: [{ buildAtSec: 30, dropAtSec: 40 }] }),
      },
      next: {
        track: makeTrack("b", 240),
        analysis: makeAnalysis({ bpm: 140, beatGridOffsetSec: 0, buildDropPairs: [{ buildAtSec: 20, dropAtSec: 30 }] }),
      },
      genreHint: "dubstep",
    });
    expect(plan.category).toBe("drop");
    expect(plan.transitionId).toBe("drop-swap");
  });

  it("targets the incoming track's Hot Cue drop (Cue 4), not the raw dropAtSec, when they differ", () => {
    const plan = planTransition({
      current: {
        track: makeTrack("a", 240),
        analysis: makeAnalysis({ bpm: 140, beatGridOffsetSec: 0, buildDropPairs: [{ buildAtSec: 30, dropAtSec: 40 }] }),
      },
      next: {
        track: makeTrack("b", 240),
        analysis: makeAnalysis({
          bpm: 140,
          beatGridOffsetSec: 0,
          dropAtSec: 90, // deliberately stale/different from the Hot Cue drop below
          buildDropPairs: [{ buildAtSec: 20, dropAtSec: 30 }],
        }),
      },
      genreHint: "dubstep",
    });
    expect(plan.transitionId).toBe("drop-swap");
    const expectedEntry = 30 - plan.windowSec; // the Hot Cue drop (Cue 4 = 30), not dropAtSec (90)
    expect(plan.incomingEntryOffsetSec).toBeGreaterThan(expectedEntry - 1);
    expect(plan.incomingEntryOffsetSec).toBeLessThanOrEqual(expectedEntry + 1);
  });

  it("falls back to Double Drop when only one deck has a confirmed Hot Cue drop", () => {
    const plan = planTransition({
      current: {
        track: makeTrack("a", 240),
        analysis: makeAnalysis({ bpm: 140, beatGridOffsetSec: 0, dropAtSec: 45 }), // no buildDropPairs
      },
      next: {
        track: makeTrack("b", 240),
        analysis: makeAnalysis({ bpm: 140, beatGridOffsetSec: 0, buildDropPairs: [{ buildAtSec: 20, dropAtSec: 30 }] }),
      },
      genreHint: "dubstep",
    });
    expect(plan.transitionId).toBe("double-drop");
  });

  it("a manual Hot Cue override on both decks is enough to make Drop Swap eligible on its own", () => {
    const currentTrack = { ...makeTrack("a", 240), hotCueOverrides: { 4: 41 } };
    const nextTrack = { ...makeTrack("b", 240), hotCueOverrides: { 4: 31 } };
    const plan = planTransition({
      current: { track: currentTrack, analysis: makeAnalysis({ bpm: 140, beatGridOffsetSec: 0 }) },
      next: { track: nextTrack, analysis: makeAnalysis({ bpm: 140, beatGridOffsetSec: 0 }) },
      genreHint: "dubstep",
    });
    expect(plan.transitionId).toBe("drop-swap");
  });
});

describe("chooseTransition — Drop Swap eligibility gate", () => {
  it("never returns drop-swap when cueDropSwapEligible isn't set", () => {
    const t = chooseTransition({
      bpmDelta: 0,
      tempoSync: true,
      genreHint: "dubstep",
      personaDjNames: ["Skrillex", "Excision"],
      camelotScore: 2,
    });
    expect(t.id).not.toBe("drop-swap");
  });

  it("can return drop-swap once cueDropSwapEligible is true and it scores best", () => {
    const t = chooseTransition({
      bpmDelta: 0,
      tempoSync: true,
      genreHint: "dubstep",
      personaDjNames: ["Skrillex", "Excision"],
      camelotScore: 2,
      cueDropSwapEligible: true,
    });
    expect(t.id).toBe("drop-swap");
  });
});

describe("planTransition — Tempo Ramp", () => {
  it("selects Tempo Ramp for a moderate BPM gap in a drum & bass context and computes a real tempo ratio", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 150 }) },
      genreHint: "dnb",
      // Reverse Tail also targets dnb and is tempo-insensitive, so it's a
      // genuine close competitor here — excluded so this test keeps
      // isolating Tempo Ramp's own selection, not an incidental scoring
      // collision with an unrelated technique.
      excludeTransitionIds: ["reverse-tail"],
    });
    expect(plan.category).toBe("tempo-ramp");
    expect(plan.tempoSync).toBe(false);
    expect(plan.tempoRatioStart).not.toBe(1);
  });
});

describe("planTransition — untrustworthy tempo data", () => {
  it("does not claim tempo-sync or attempt a tempo ratio when both tracks' BPM confidence is too low to trust, even if the numbers happen to match", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 120, bpmConfidence: 0.05 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 120, bpmConfidence: 0.05 }) },
    });
    expect(plan.tempoSync).toBe(false);
    expect(plan.tempoRatioStart).toBe(1);
  });

  it("still trusts a confident, genuinely matched pair", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128, bpmConfidence: 0.8 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128, bpmConfidence: 0.8 }) },
    });
    expect(plan.tempoSync).toBe(true);
  });
});

describe("planTransition — BPM mismatch penalty scales with severity", () => {
  it("heavily penalizes tempo-sensitive techniques for a genuinely large mismatch, even with a favorable genre hint", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 90 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 137 }) },
      genreHint: "house",
    });
    expect(["blend", "eq-filter", "eq-kill"]).not.toContain(plan.category);
  });
});

describe("planTransition — anti-repetition", () => {
  it("avoids repeating the same transition immediately after it was just used, when another scores similarly", () => {
    const args = {
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128, keyConfidence: 0 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128, keyConfidence: 0 }) },
    };
    const first = planTransition(args);
    expect(first.transitionId).toBe("auto-sync-blend");
    const second = planTransition({ ...args, recentTransitionIds: [first.transitionId] });
    expect(second.transitionId).not.toBe("auto-sync-blend");
  });
});

describe("planTransition — DJ Set Modes", () => {
  // Identical BPM (128/128) and no genre hint means every transition passes
  // its own idealBpmDeltaMax check equally, so the mode bias alone decides
  // the winner — an unambiguous way to test each mode's steering.
  function matchedPairPlan(djMode: Parameters<typeof planTransition>[0]["djMode"]) {
    return planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128, keyConfidence: 0 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128, keyConfidence: 0 }) },
      djMode,
    });
  }

  it("defaults to auto-sync-blend with no mode bias", () => {
    expect(matchedPairPlan("auto").transitionId).toBe("auto-sync-blend");
  });

  it("Wedding mode avoids flashy effects and favors a clean digital blend", () => {
    const plan = matchedPairPlan("wedding");
    expect(plan.transitionId).toBe("auto-sync-blend");
    expect(["scratch", "tag-sample", "riser", "brake"]).not.toContain(plan.category);
  });

  it("Chill mode favors a long smooth blend", () => {
    const plan = matchedPairPlan("chill");
    expect(plan.category).toBe("blend");
  });

  it("Party mode leans into a crowd-hype tag/sample moment", () => {
    expect(matchedPairPlan("party").transitionId).toBe("tag-drop");
  });

  it("Open Format mode leans into a tempo ramp for bold bridging", () => {
    expect(matchedPairPlan("open-format").transitionId).toBe("tempo-ramp-blend");
  });

  it("Club mode favors a clean beatmatched technique over scratch/brake/riser", () => {
    const plan = matchedPairPlan("club");
    expect(["blend", "eq-filter", "digital"]).toContain(plan.category);
  });
});

describe("planTransition — Beat Repeat", () => {
  it("resolves to the loop-roll effect when forced", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128 }) },
      forceTransitionId: "beat-repeat-transition",
    });
    expect(plan.transitionId).toBe("beat-repeat-transition");
    expect(plan.category).toBe("beat-repeat");
    expect(plan.effect).toBe("loop-roll");
  });

  it("Party mode favors it over a plain blend", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128, keyConfidence: 0 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128, keyConfidence: 0 }) },
      djMode: "party",
      excludeTransitionIds: ["tag-drop", "word-play-drop"], // isolate beat-repeat's own bias from party's other favorites
    });
    expect(plan.category).toBe("beat-repeat");
  });

  it("Wedding and Chill modes avoid it, same as scratch/tag-sample", () => {
    for (const djMode of ["wedding", "chill"] as const) {
      const plan = planTransition({
        current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128, keyConfidence: 0 }) },
        next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128, keyConfidence: 0 }) },
        djMode,
      });
      expect(plan.category).not.toBe("beat-repeat");
    }
  });
});

describe("planTransition — Three-Band Sweep", () => {
  it("resolves to the channel-eq-work effect when forced, in the existing eq-filter category", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128 }) },
      forceTransitionId: "three-band-sweep",
    });
    expect(plan.transitionId).toBe("three-band-sweep");
    expect(plan.category).toBe("eq-filter");
    expect(plan.effect).toBe("channel-eq-work");
  });
});

describe("planTransition — Vocal Layering", () => {
  it("resolves to the vocal-layer effect when forced, and is executable", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128 }) },
      forceTransitionId: "vocal-layering",
    });
    expect(plan.transitionId).toBe("vocal-layering");
    expect(plan.category).toBe("vocal");
    expect(plan.effect).toBe("vocal-layer");
  });
});

describe("planTransition — Reverse Tail", () => {
  it("resolves to the reverse-out effect when forced, and is executable", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128 }) },
      forceTransitionId: "reverse-tail",
    });
    expect(plan.transitionId).toBe("reverse-tail");
    expect(plan.category).toBe("reverse");
    expect(plan.effect).toBe("reverse-out");
  });
});

describe("planTransition — Loop Hold", () => {
  it("resolves to the loop-hold effect when forced, and is executable", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128 }) },
      forceTransitionId: "loop-hold-transition",
    });
    expect(plan.transitionId).toBe("loop-hold-transition");
    expect(plan.category).toBe("loop");
    expect(plan.effect).toBe("loop-hold");
  });
});

describe("stutterGateCurves", () => {
  it("only ever has one deck audible at a time", () => {
    const { outCurve, inCurve } = stutterGateCurves(32, 8);
    for (let i = 0; i < 32; i++) {
      expect(outCurve[i] + inCurve[i]).toBe(1);
    }
  });

  it("always ends on the incoming deck", () => {
    const { outCurve, inCurve } = stutterGateCurves(32, 8);
    expect(outCurve[31]).toBe(0);
    expect(inCurve[31]).toBe(1);
  });

  it("toggles between decks more than once across the window", () => {
    const { inCurve } = stutterGateCurves(32, 8);
    let toggles = 0;
    for (let i = 1; i < 32; i++) {
      if (inCurve[i] !== inCurve[i - 1]) toggles++;
    }
    expect(toggles).toBeGreaterThan(1);
  });
});

describe("spinUpGainCurves", () => {
  it("starts with the outgoing deck full and the incoming deck silent", () => {
    const { outCurve, inCurve } = spinUpGainCurves(20, 0.25);
    expect(outCurve[0]).toBe(1);
    expect(inCurve[0]).toBe(0);
  });

  it("has fully handed off to the incoming deck well before the window ends, so its pitch ramp is audible on its own", () => {
    const { outCurve, inCurve } = spinUpGainCurves(20, 0.25);
    expect(outCurve[10]).toBe(0);
    expect(inCurve[10]).toBe(1);
    expect(outCurve[19]).toBe(0);
    expect(inCurve[19]).toBe(1);
  });
});

describe("mashupGainCurves", () => {
  it("starts with the outgoing deck full and the incoming deck silent", () => {
    const { outCurve, inCurve } = mashupGainCurves();
    expect(outCurve[0]).toBe(1);
    expect(inCurve[0]).toBe(0);
  });

  it("resolves to the incoming deck full and the outgoing deck silent — never a sudden stop", () => {
    const { outCurve, inCurve } = mashupGainCurves();
    const last = outCurve.length - 1;
    expect(outCurve[last]).toBeCloseTo(0, 5);
    expect(inCurve[last]).toBeCloseTo(1, 5);
  });

  it("holds both decks at the shared mid-level through the bulk of the overlap", () => {
    const { outCurve, inCurve } = mashupGainCurves(128, 0.15, 0.7, 0.75);
    const midIndex = Math.round(128 * 0.4); // well inside the 0.15-0.7 hold window
    expect(outCurve[midIndex]).toBeCloseTo(0.75, 5);
    expect(inCurve[midIndex]).toBeCloseTo(0.75, 5);
  });

  it("never overshoots 1 or dips below 0 on either curve", () => {
    const { outCurve, inCurve } = mashupGainCurves();
    for (let i = 0; i < outCurve.length; i++) {
      expect(outCurve[i]).toBeGreaterThanOrEqual(-1e-9);
      expect(outCurve[i]).toBeLessThanOrEqual(1 + 1e-9);
      expect(inCurve[i]).toBeGreaterThanOrEqual(-1e-9);
      expect(inCurve[i]).toBeLessThanOrEqual(1 + 1e-9);
    }
  });
});

describe("planTransition — shortWhy (the mascot's terse reason)", () => {
  it("credits tempo + key match when both are strong and learned weight isn't a factor", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128, camelotKey: "8A" }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128.5, camelotKey: "8A" }) },
    });
    expect(plan.tempoSync).toBe(true);
    expect(plan.shortWhy).toBe("Blending on tempo + key match");
  });

  it("credits the learned weight when it's the dominant, decisive factor", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 100 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 140 }) },
      categoryWeights: { reverb: 12 },
    });
    expect(plan.category).toBe("reverb");
    expect(plan.shortWhy).toContain("Leaning into your usual pick");
  });

  it("doesn't credit learned weight below the callout threshold — a single small nudge isn't a pattern yet", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 100 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 140 }) },
      categoryWeights: { reverb: 2 },
    });
    expect(plan.shortWhy).not.toContain("usual pick");
  });

  it("labels a manual override as the user's own pick, not a scored reason", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis() },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis() },
      forceTransitionId: "reverb-wash",
    });
    expect(plan.shortWhy).toContain("your pick");
  });
});

describe("chooseTransition — Spin Up vs. its near-twin Spinback", () => {
  it("prefers Spin Up when Spinback (identical genre/persona fit) was just used", () => {
    const t = chooseTransition({
      bpmDelta: 0.02,
      tempoSync: true,
      genreHint: "hip-hop",
      personaDjNames: ["Kool Herc"],
      recentTransitionIds: ["spinback"],
    });
    expect(t.id).toBe("spin-up");
  });
});

describe("chooseTransition — Word Play vs. its near-twin Tag/Sample", () => {
  it("prefers Word Play when Tag/Sample (identical genre/persona fit) was just used", () => {
    const t = chooseTransition({
      bpmDelta: 0.02,
      tempoSync: true,
      genreHint: "hip-hop",
      personaDjNames: ["Diplo"],
      recentTransitionIds: ["tag-drop"],
    });
    expect(t.id).toBe("word-play-drop");
  });
});

describe("chooseTransition — manual override (forceTransitionId)", () => {
  it("returns exactly the forced transition even when it would score poorly on merit", () => {
    const t = chooseTransition({
      bpmDelta: 0.02,
      tempoSync: true,
      genreHint: null,
      personaDjNames: [],
      forceTransitionId: "reverb-wash",
    });
    expect(t.id).toBe("reverb-wash");
  });

  it("falls back to normal scoring if the forced id doesn't exist or isn't executable", () => {
    const normal = chooseTransition({ bpmDelta: 0, tempoSync: true, genreHint: null, personaDjNames: [] });
    const forcedBogus = chooseTransition({
      bpmDelta: 0,
      tempoSync: true,
      genreHint: null,
      personaDjNames: [],
      forceTransitionId: "not-a-real-transition",
    });
    const forcedNonExecutable = chooseTransition({
      bpmDelta: 0,
      tempoSync: true,
      genreHint: null,
      personaDjNames: [],
      forceTransitionId: "acapella-mashup", // data-only, executable: false
    });
    expect(forcedBogus.id).toBe(normal.id);
    expect(forcedNonExecutable.id).toBe(normal.id);
  });
});

describe("chooseTransition — reroll (excludeTransitionIds)", () => {
  it("picks a different transition than the one just excluded", () => {
    const ctx = {
      bpmDelta: 0,
      tempoSync: true,
      genreHint: null,
      personaDjNames: [],
    };
    const first = chooseTransition(ctx);
    const rerolled = chooseTransition({ ...ctx, excludeTransitionIds: [first.id] });
    expect(rerolled.id).not.toBe(first.id);
  });

  it("falls back to unrestricted scoring instead of breaking when every candidate is excluded", () => {
    const ctx = {
      bpmDelta: 0,
      tempoSync: true,
      genreHint: null,
      personaDjNames: [],
    };
    const normal = chooseTransition(ctx);
    const allExcluded = chooseTransition({
      ...ctx,
      excludeTransitionIds: ["hard-cut", "quick-chop", "long-blend", "phrase-blend", "auto-sync-blend"],
    });
    // With the top scorers excluded but not literally every transition,
    // this should still return something real and executable, not crash.
    expect(allExcluded.executable).toBe(true);
    expect(typeof allExcluded.id).toBe("string");
    void normal;
  });
});

describe("chooseTransition — varietyBias", () => {
  it("pushes harder against repeating the same pick than the default anti-repetition penalty alone", () => {
    // With "cut" entirely disabled (Hard Cut and Quick Chop are both
    // executable: false by user preference — no sudden stops, ever),
    // "Echo Out" is the strongest tempo-insensitive pick for a dubstep-
    // tagged, wide-tempo-gap pair. The default -7 repetition penalty isn't
    // enough to dislodge its lead here, but varietyBias's doubled -14
    // penalty is — a real, still-observable effect of the flag now that
    // its old "avoid the defensive cut" behavior has nothing left to do.
    const ctx = {
      bpmDelta: 0.2,
      tempoSync: false,
      genreHint: "dubstep",
      personaDjNames: [],
      // Reverse Tail also targets dubstep and is tempo-insensitive, so it's
      // a genuine close competitor here — excluded so this test keeps
      // isolating the specific dynamic it's about (the repetition penalty
      // on echo-out), not incidental scoring collisions with an unrelated
      // technique.
      excludeTransitionIds: ["reverse-tail"],
    };
    const top = chooseTransition(ctx);
    expect(top.id).toBe("echo-out");

    const recentCtx = { ...ctx, recentTransitionIds: [top.id] };
    const withoutBias = chooseTransition(recentCtx);
    expect(withoutBias.id).toBe(top.id); // single penalty doesn't dislodge the leader

    const withBias = chooseTransition({ ...recentCtx, varietyBias: true });
    expect(withBias.id).not.toBe(top.id); // doubled penalty does
  });
});

// ---------------------------------------------------------------------------
// Bar/phrase matching from the song map (src/lib/song-map.ts)
// ---------------------------------------------------------------------------

function makeSongMap(barSec: number, bars = 40): NonNullable<TrackAnalysis["songMap"]> {
  const downbeats = Array.from({ length: bars }, (_, i) => +(i * barSec).toFixed(4));
  return {
    version: 1,
    durationSec: bars * barSec,
    bpm: (4 * 60) / barSec,
    tempoConfidence: 0.6,
    beatsPerBar: 4,
    beats: [],
    downbeatPhase: 0,
    downbeatConfidence: 0.9,
    downbeats,
    phrases: {
      bars8: downbeats.filter((_, i) => i % 8 === 0),
      bars16: downbeats.filter((_, i) => i % 16 === 0),
      bars32: downbeats.filter((_, i) => i % 32 === 0),
      confidence: 0.5,
    },
    sections: [],
  };
}

describe("planTransition with song maps", () => {
  const bar = 1.875; // 128 BPM

  it("starts the incoming track on a phrase boundary, on the same beat of the bar as the outgoing track", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128, songMap: makeSongMap(bar) }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128, energyOnsetSec: 12.4, songMap: makeSongMap(bar) }) },
      currentElapsedSec: bar * 10 + bar / 2, // half way through a bar = beat 3 of 4
      forceTransitionId: "long-blend",
    });
    // raw entry 12.4 s -> phrase boundary at 15 s (within two bars) -> + half a bar (14.06 s, the same beat of the bar
    // one bar earlier, is closer to the wanted 12.4 s than 15.94 s)
    expect(plan.incomingEntryOffsetSec).toBeCloseTo(15 + bar / 2 - bar, 3);
  });

  it("keeps drop transitions on the nearest bar line instead of a distant phrase boundary", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128, songMap: makeSongMap(bar) }) },
      next: {
        track: makeTrack("b", 240),
        analysis: makeAnalysis({ bpm: 128, dropAtSec: 30, energyOnsetSec: 5, songMap: makeSongMap(bar) }),
      },
      currentElapsedSec: bar * 10,
      forceTransitionId: "double-drop",
    });
    // raw = drop 30 s - window; the result is a bar line (multiple of 1.875), not forced onto an 8-bar phrase (multiples of 15)
    const bars = plan.incomingEntryOffsetSec / bar;
    expect(Math.abs(bars - Math.round(bars))).toBeLessThan(1e-3);
    expect(plan.incomingEntryOffsetSec % 15).not.toBeCloseTo(0, 3);
  });

  it("lands a drop transition's entry within a bar of where the incoming drop needs it, whatever beat the outgoing track is on", () => {
    for (const beatOfBar of [0, 1, 2, 3, 3.9]) {
      const plan = planTransition({
        current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128, songMap: makeSongMap(bar) }) },
        next: {
          track: makeTrack("b", 240),
          analysis: makeAnalysis({ bpm: 128, dropAtSec: 60, energyOnsetSec: 5, songMap: makeSongMap(bar) }),
        },
        currentElapsedSec: bar * 10 + (beatOfBar / 4) * bar,
        forceTransitionId: "double-drop",
      });
      expect(Math.abs(plan.incomingEntryOffsetSec - (60 - plan.windowSec))).toBeLessThanOrEqual(bar + 1e-6);
    }
  });

  it("skips bar matching when a song map's tempo disagrees with the track's analysed tempo", () => {
    const base = {
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128, energyOnsetSec: 12.4 }) },
      currentElapsedSec: 21.3,
      forceTransitionId: "long-blend",
    };
    const without = planTransition(base);
    // maps say 75 BPM (bar = 3.2 s) while the analysis says 128: the two grids can't both be right
    const wrongTempoMap = makeSongMap(3.2);
    const plan = planTransition({
      ...base,
      current: { ...base.current, analysis: { ...base.current.analysis, songMap: wrongTempoMap } },
      next: { ...base.next, analysis: { ...base.next.analysis, songMap: wrongTempoMap } },
    });
    expect(plan.incomingEntryOffsetSec).toBeCloseTo(without.incomingEntryOffsetSec, 6);
  });

  it("falls back to the beat-grid logic unchanged when either track has no usable song map", () => {
    const base = {
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 128 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 128, energyOnsetSec: 12.4 }) },
      currentElapsedSec: 21.3,
      forceTransitionId: "long-blend",
    };
    const without = planTransition(base);
    const oneSided = planTransition({
      ...base,
      next: { ...base.next, analysis: { ...base.next.analysis, songMap: makeSongMap(bar) } },
    });
    expect(oneSided.incomingEntryOffsetSec).toBeCloseTo(without.incomingEntryOffsetSec, 6);
    const untrusted = { ...makeSongMap(bar), downbeatConfidence: 0.05 };
    const bothButUntrusted = planTransition({
      current: { ...base.current, analysis: { ...base.current.analysis, songMap: untrusted } },
      next: { ...base.next, analysis: { ...base.next.analysis, songMap: untrusted } },
      currentElapsedSec: base.currentElapsedSec,
      forceTransitionId: "long-blend",
    });
    expect(bothButUntrusted.incomingEntryOffsetSec).toBeCloseTo(without.incomingEntryOffsetSec, 6);
  });
});

describe("chooseTransition — vocal stem bonus", () => {
  // Everything but Vocal Layering is excluded, so its own breakdown is what comes back.
  const allOthers = transitions.filter((t) => t.executable && t.id !== "vocal-layering").map((t) => t.id);
  const base = { bpmDelta: 0.02, tempoSync: true, genreHint: "house", personaDjNames: [], excludeTransitionIds: allOthers };

  it("gives Vocal Layering a bonus only when the incoming vocal stem is ready", () => {
    const withStem = chooseTransitionWithBreakdown({ ...base, vocalStemReady: true });
    const withoutStem = chooseTransitionWithBreakdown({ ...base, vocalStemReady: false });
    expect(withStem.entry.id).toBe("vocal-layering");
    expect(withStem.breakdown?.stemBonus).toBeGreaterThan(0);
    expect(withoutStem.breakdown?.stemBonus).toBe(0);
    expect(withStem.breakdown!.total).toBeGreaterThan(withoutStem.breakdown!.total);
  });

  it("gives no stem bonus to any other transition, ready or not", () => {
    const others = transitions.filter((t) => t.executable && t.id !== "vocal-layering").map((t) => t.id);
    for (const id of others.slice(0, 6)) {
      const exclude = transitions.filter((t) => t.executable && t.id !== id).map((t) => t.id);
      const result = chooseTransitionWithBreakdown({ ...base, excludeTransitionIds: exclude, vocalStemReady: true });
      expect(result.breakdown?.stemBonus).toBe(0);
    }
  });

  it("explains the pick in the mascot's short why when the stem bonus decided it", () => {
    const plan = planTransition({
      current: { track: makeTrack("a", 240), analysis: makeAnalysis({ bpm: 124 }) },
      next: { track: makeTrack("b", 240), analysis: makeAnalysis({ bpm: 125, energyOnsetSec: 8 }) },
      genreHint: "house",
      excludeTransitionIds: allOthers,
      vocalStemReady: true,
    });
    expect(plan.transitionId).toBe("vocal-layering");
    expect(plan.shortWhy).toMatch(/vocal/i);
  });
});

describe("how long two songs may overlap (the first song must be out soon after the second is in)", () => {
  it("overlapSecFor is one bar, held between 1.5 s and 3 s", () => {
    expect(overlapSecFor(120)).toBeCloseTo(2); // a bar at 120 BPM
    expect(overlapSecFor(90)).toBeCloseTo(2.67, 1);
    expect(overlapSecFor(60)).toBe(MAX_OVERLAP_SEC); // a slow tempo: a bar would be 4 s
    expect(overlapSecFor(200)).toBe(MIN_OVERLAP_SEC); // a fast one: 1.2 s would be heard as a cut
    expect(overlapSecFor(0)).toBeCloseTo(2); // no tempo: the 120 BPM default
    expect(overlapSecFor(NaN)).toBeCloseTo(2);
    expect([MIN_OVERLAP_SEC, MAX_OVERLAP_SEC]).toEqual([1.5, 3]);
  });

  it("quickOutGains: the first song is silent at the end, the loudness stays even, and it goes out sooner than an equal-power fade would", () => {
    expect(quickOutGains(0)).toEqual({ outGain: 1, inGain: 0 });
    expect(quickOutGains(1).outGain).toBeCloseTo(0);
    expect(quickOutGains(1).inGain).toBeCloseTo(1);
    for (let i = 0; i <= 200; i++) {
      const { outGain, inGain } = quickOutGains(i / 200);
      const power = outGain ** 2 + inGain ** 2;
      expect(power).toBeGreaterThan(0.7); // never more than about 1.5 dB under the loudness of one song
      expect(power).toBeLessThan(1.05);
    }
    // the time the first song spends above 0.2: an equal-power fade keeps it there for about 87% of the hand-over, this one for about 76%
    const timeAbove = (gainAt: (p: number) => number) => {
      let n = 0;
      for (let i = 0; i <= 1000; i++) if (gainAt(i / 1000) > 0.2) n++;
      return n / 1001;
    };
    expect(timeAbove((p) => equalPowerGains(p).outGain)).toBeGreaterThan(0.85);
    expect(timeAbove((p) => quickOutGains(p).outGain)).toBeLessThan(0.8); // about 76%
    // at the half-way point the first song is already quieter than the second, where an equal-power fade has them level
    expect(quickOutGains(0.5).outGain).toBeLessThan(quickOutGains(0.5).inGain * 0.9);
  });

  it("quickOutGains clamps its input", () => {
    expect(quickOutGains(-3)).toEqual({ outGain: 1, inGain: 0 });
    expect(quickOutGains(7).outGain).toBeCloseTo(0);
  });

  it("quickOutCurves runs the whole window as one hand-over: the first song never rises, the second never falls, the first is under 0.2 only once the second is above 0.9", () => {
    const { outCurve, inCurve } = quickOutCurves();
    expect(outCurve[0]).toBe(1);
    expect(inCurve[0]).toBe(0);
    expect(outCurve[outCurve.length - 1]).toBeCloseTo(0);
    expect(inCurve[inCurve.length - 1]).toBeCloseTo(1);
    for (let i = 1; i < outCurve.length; i++) {
      expect(outCurve[i]).toBeLessThanOrEqual(outCurve[i - 1] + 1e-6);
      expect(inCurve[i]).toBeGreaterThanOrEqual(inCurve[i - 1] - 1e-6);
    }
    // by 80% of the window the first song is under 0.2 (an equal-power fade only gets there at about 87%)
    expect(outCurve[Math.floor(outCurve.length * 0.8)]).toBeLessThan(0.2);
    expect(outCurve[Math.floor(outCurve.length * 0.8)]).toBeLessThan(equalPowerCurves().outCurve[Math.floor(outCurve.length * 0.8)]);
  });

  // `byGenre`: the pin is the planner's (the person did not pick it by name), so the overlap cap applies to it.
  const forcedArgs = (id: string, bpm: number, overrideSec?: number, byGenre = true) => {
    const a = makeAnalysis({ bpm, bpmConfidence: 0.9 });
    return {
      current: { track: makeTrack("a", 240), analysis: a },
      next: { track: makeTrack("b", 240), analysis: a },
      forceTransitionId: id,
      overrideSec,
      djMode: "auto" as const,
      quantize: true,
      chosenByGenre: byGenre,
    };
  };
  const forced = (id: string, bpm: number, overrideSec?: number, byGenre = true) => planTransition(forcedArgs(id, bpm, overrideSec, byGenre));

  it("every plain-overlap transition has a window of at most one bar (1.5 to 3 s) and the quick-out hand-over", () => {
    const ids = transitions.filter((t) => QUICK_OUT_CATEGORIES.has(t.category)).map((t) => t.id);
    expect(ids.length).toBeGreaterThan(5);
    let checked = 0;
    for (const bpm of [70, 95, 120, 128, 150]) {
      for (const id of ids) {
        const plan = forced(id, bpm);
        if (plan.transitionId !== id) continue; // the engine refused this pin for this pair (it keeps its own rules)
        checked++;
        expect(plan.handOver, `${id} @ ${bpm}`).toBe("quick-out");
        expect(plan.windowSec, `${id} @ ${bpm}`).toBeLessThanOrEqual(overlapSecFor(bpm) + 1e-9);
        expect(plan.windowSec, `${id} @ ${bpm}`).toBeGreaterThanOrEqual(MIN_OVERLAP_SEC);
        expect(plan.windowSec).toBeLessThanOrEqual(MAX_OVERLAP_SEC);
      }
    }
    expect(checked, "the pins were all refused, so nothing was checked").toBeGreaterThan(ids.length);
  });

  it("the long techniques keep their own window and the equal-power hand-over", () => {
    let checked = 0;
    for (const id of ["riser-uplift", "tempo-ramp-blend"]) {
      const plan = forced(id, 128);
      if (plan.transitionId !== id) continue;
      checked++;
      expect(plan.handOver, id).toBe("equal-power");
      expect(plan.windowSec, id).toBeGreaterThan(MAX_OVERLAP_SEC);
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("the longer techniques overlap for half as many beats as they did: riser and drop swap 8, tempo ramp 32, vocal layering 8, reverse 4", () => {
    const beats: [string, number][] = [["riser-uplift", 8], ["drop-swap", 8], ["tempo-ramp-blend", 32], ["vocal-layering", 8], ["reverse-out", 4]];
    let checked = 0;
    for (const [id, expected] of beats) {
      const plan = forced(id, 120);
      if (plan.transitionId !== id) continue; // refused for this pair (stems, cue points)
      checked++;
      expect(plan.windowSec, id).toBeCloseTo((expected * 60) / 120);
    }
    expect(checked).toBeGreaterThanOrEqual(3);
  });

  it("vocal layering keeps its own length (the acapella needs the window)", () => {
    const plan = forced("vocal-layering", 128);
    if (plan.transitionId === "vocal-layering") {
      expect(plan.handOver).toBe("equal-power");
      expect(plan.windowSec).toBeGreaterThan(MAX_OVERLAP_SEC);
    }
    expect(QUICK_OUT_CATEGORIES.has("vocal")).toBe(false);
  });

  it("a length the genre planner chose is still held to a bar, unlike the person's own", () => {
    const planned = planTransition({ ...forcedArgs("phrase-blend", 128), overrideSec: 16, overrideIsPlanned: true });
    expect(planned.handOver).toBe("quick-out");
    expect(planned.windowSec).toBeLessThanOrEqual(overlapSecFor(128) + 1e-9);
    const persons = planTransition({ ...forcedArgs("phrase-blend", 128), overrideSec: 16 });
    expect(persons.handOver).toBe("equal-power");
    expect(persons.windowSec).toBeCloseTo(16);
  });

  it("a transition the person pinned by name keeps the length it is named for", () => {
    const plan = forced("long-blend", 128, undefined, false);
    expect(plan.transitionId).toBe("long-blend");
    expect(plan.handOver).toBe("equal-power");
    expect(plan.windowSec).toBeGreaterThan(MAX_OVERLAP_SEC);
  });

  it("the person's own crossfade length is honoured, not cut to a bar", () => {
    const plan = forced("long-blend", 128, 20);
    expect(plan.windowSec).toBeCloseTo(20);
    expect(plan.handOver).toBe("equal-power");
  });
});

describe("naturalEndDue", () => {
  it("starts one check early, so a late check still leaves the whole window", () => {
    expect(naturalEndDue(AUTO_DJ_OFF_FADE_SEC + AUTO_CHECK_SEC + 0.01, AUTO_DJ_OFF_FADE_SEC)).toBe(false);
    expect(naturalEndDue(AUTO_DJ_OFF_FADE_SEC + AUTO_CHECK_SEC, AUTO_DJ_OFF_FADE_SEC)).toBe(true);
  });

  it("adds the extra lead of a song still being fetched", () => {
    expect(naturalEndDue(6, 2, 4)).toBe(true);
    expect(naturalEndDue(6, 2)).toBe(false);
  });
});
