import { describe, expect, it } from "vitest";
import {
  applyInsert,
  chooseInsert,
  describeInsert,
  FADE_MAX_TEMPO_GAP,
  hasSoundFor,
  paceOf,
  pairInsert,
  ARM_MARGIN_SEC,
  energyBefore,
  engineerInsert,
  entryFor,
  HARD_PAIR_RATE_DELTA,
  INSERT_STYLES,
  insertsAllowed,
  insertSoundsByStyle,
  insertStyleOf,
  isHardPair,
  levelProfile,
  measureSound,
  pairTempoGap,
  PREROLL_SEC,
  pickCut,
  pickEntry,
  prerollRate,
  profileLevel,
  rememberInsert,
  RISER_MAX_SEC,
  soundGain,
  type CutPoint,
  type EngineerInput,
  type EntryPoints,
  type InsertGate,
  type InsertStyle,
} from "./insertTransition";
import { ECHO_FEEDBACK } from "./echoOut";
import type { ParamLike } from "./djEq";
import type { TrackAnalysis } from "./audio-analysis";
import type { SongMap } from "./song-map";
import type { FxCategory } from "@/types/music";

// 120 BPM: a beat is 0.5 s, a bar 2 s, an eight-bar phrase 16 s.
function analysis(over: Partial<TrackAnalysis> = {}): TrackAnalysis {
  return { bpm: 120, bpmConfidence: 0.9, beatGridOffsetSec: 0, energyOnsetSec: 8, key: null, keyConfidence: 0, camelotKey: null, breakdownAtSec: null, dropAtSec: null, buildDropPairs: [], waveformPeaks: Array(400).fill(0.8), fallback: false, ...over };
}

const every = (step: number, until: number) => Array.from({ length: Math.floor(until / step) + 1 }, (_, i) => i * step);

function songMap(downbeatConfidence = 0.9): SongMap {
  return {
    version: 1,
    durationSec: 200,
    bpm: 120,
    tempoConfidence: 0.9,
    beatsPerBar: 4,
    beats: every(0.5, 200),
    downbeatPhase: 0,
    downbeatConfidence,
    downbeats: every(2, 200),
    phrases: { bars8: every(16, 200), bars16: every(32, 200), bars32: every(64, 200) },
    sections: [],
  } as unknown as SongMap;
}

const fx = (name: string, over: Partial<{ id: string; tags: string[]; category: FxCategory; durationSec: number }> = {}) => ({
  id: name,
  name,
  tags: [] as string[],
  category: "transition" as FxCategory,
  durationSec: 4,
  ...over,
});

describe("insertStyleOf", () => {
  it("reads the style from the name of a sound filed as a Transition", () => {
    expect(insertStyleOf(fx("91V_PUKG_fx_spinback_rewind_slow_down"))).toBe("spinback");
    expect(insertStyleOf(fx("BH_Kit4_fx_spin"))).toBe("spinback");
    expect(insertStyleOf(fx("STCR2_SG_FX_Upsweep_Slow"))).toBe("riser");
    expect(insertStyleOf(fx("Digital Wind Build Up Rising Riser"))).toBe("riser");
    expect(insertStyleOf(fx("KSHMR_sok5_fx_sweep_transition_supernova"))).toBe("wash");
  });
  it("matches whole words only, so a song loop is not taken for an effect", () => {
    expect(insertStyleOf(fx("Sunrise Guitar Loop"))).toBeNull();
    expect(insertStyleOf(fx("Spinning Wheel Groove"))).toBeNull();
    expect(insertStyleOf(fx("Washington Drums"))).toBeNull();
  });
  it("lets an insert tag decide, whatever the name and category say", () => {
    expect(insertStyleOf(fx("deep space verb", { tags: [" Insert-Wash "], category: "effect" }))).toBe("wash");
    expect(insertStyleOf(fx("spin", { tags: ["insert-riser"] }))).toBe("riser");
  });
  it("does not guess from the name outside the Transition category", () => {
    expect(insertStyleOf(fx("Upsweep", { category: "effect" }))).toBeNull();
  });
  it("leaves out sounds that are too long or have no length", () => {
    expect(insertStyleOf(fx("spin", { durationSec: 30, tags: ["insert-spinback"] }))).toBeNull();
    expect(insertStyleOf(fx("spin", { durationSec: 0 }))).toBeNull();
  });
  it("sorts a library into the three styles", () => {
    const sorted = insertSoundsByStyle([fx("spin"), fx("riser"), fx("sweep"), fx("clap")]);
    expect(INSERT_STYLES.map((s) => sorted[s].length)).toEqual([1, 1, 1]);
  });
});

describe("which pairs are hard to sync", () => {
  it("measures the tempo gap after allowing half and double time", () => {
    expect(pairTempoGap(analysis({ bpm: 100 }), analysis({ bpm: 120 }))).toBeCloseTo(1 / 6, 2);
    expect(pairTempoGap(analysis({ bpm: 70 }), analysis({ bpm: 140 }))).toBeCloseTo(0, 6);
  });
  it("calls a pair hard only past the limit", () => {
    expect(isHardPair(analysis({ bpm: 120 }), analysis({ bpm: 120 * (1 + HARD_PAIR_RATE_DELTA + 0.03) }))).toBe(true);
    expect(isHardPair(analysis({ bpm: 120 }), analysis({ bpm: 126 }))).toBe(false);
  });
  it("says nothing when a tempo is not trusted", () => {
    expect(pairTempoGap(analysis({ bpmConfidence: 0.1 }), analysis({ bpm: 90 }))).toBeNull();
    expect(pairTempoGap(analysis(), analysis({ fallback: true }))).toBeNull();
    expect(isHardPair(analysis(), analysis({ bpm: 0 }))).toBe(false);
  });
});

describe("pace labels", () => {
  const side = (pace: string | null, over: Partial<TrackAnalysis> = {}) => ({
    tags: pace ? ["holiday", `pace-${pace}`] : ["holiday"],
    analysis: analysis({ camelotKey: "8A", keyConfidence: 0.9, ...over }),
  });
  const styleOf = (a: Parameters<typeof pairInsert>[0], b: Parameters<typeof pairInsert>[1]) => pairInsert(a, b)?.only;

  it("reads a pace from the tags, slow first when there are two", () => {
    expect(paceOf([" Pace-Slow "])).toBe("slow");
    expect(paceOf(["pace-middle", "pace-energetic"])).toBe("energetic");
    expect(paceOf(["pace-energetic", "pace-slow"])).toBe("slow");
    expect(paceOf(["slow jam"])).toBeNull();
    expect(paceOf(undefined)).toBeNull();
  });
  it("echoes a slow song both in and out, however close the pair is", () => {
    expect(styleOf(side("slow"), side("energetic"))).toBe("wash");
    expect(styleOf(side("energetic"), side("slow"))).toBe("wash");
  });
  it("fades two songs close in tempo and key", () => {
    expect(pairInsert(side("energetic"), side("energetic"))).toBeNull();
    expect(pairInsert(side("middle"), side("energetic", { bpm: 120 * (1 + FADE_MAX_TEMPO_GAP - 0.01), camelotKey: "9A" }))).toBeNull();
    expect(pairInsert(side("middle", { bpm: 70 }), side("middle", { bpm: 140 }))).toBeNull();
  });
  it("spins into an energetic song, and rises into any other, when the tempo is not close", () => {
    expect(styleOf(side("middle"), side("energetic", { bpm: 132 }))).toBe("spinback");
    expect(styleOf(side("energetic"), side("middle", { bpm: 132 }))).toBe("riser");
  });
  it("does not fade keys that clash or are not known", () => {
    expect(styleOf(side("middle"), side("energetic", { camelotKey: "2B" }))).toBe("spinback");
    expect(styleOf(side("middle"), side("middle", { camelotKey: null }))).toBe("riser");
    expect(styleOf(side("middle"), side("middle", { keyConfidence: 0.01 }))).toBe("riser");
  });
  it("plays no sound without a sure tempo on both songs", () => {
    expect(pairInsert(side("slow", { bpmConfidence: 0.1 }), side("energetic"))).toBeNull();
    expect(pairInsert(side("middle"), side("energetic", { fallback: true }))).toBeNull();
  });
  it("needs a sound of the called-for style, or of any style when the DJ picks", () => {
    const noWash = { spinback: [1], riser: [], wash: [] };
    expect(hasSoundFor({ only: "wash", lead: null, why: null }, noWash)).toBe(false);
    expect(hasSoundFor({ only: "spinback", lead: null, why: null }, noWash)).toBe(true);
    expect(hasSoundFor({ only: null, lead: null, why: null }, noWash)).toBe(true);
    expect(hasSoundFor({ only: null, lead: null, why: null }, { spinback: [], riser: [], wash: [] })).toBe(false);
  });
  it("leaves a pair with an unlabelled song to the tempo-gap rule, the DJ picking the style", () => {
    expect(pairInsert(side("slow"), side(null))).toBeNull();
    expect(pairInsert(side(null), side("energetic", { bpm: 150 }))).toEqual({ only: null, lead: null, why: null });
  });
});

describe("insertsAllowed: what the listener has asked for", () => {
  const open: InsertGate = { songSyncEnabled: true, songSyncAuto: true, songSyncInserts: true, forcedTransitionId: null, rerolledTransitionIds: [], genreOwnsPair: false };
  it("allows an insert with both switches on and nothing else chosen", () => {
    expect(insertsAllowed(open)).toBe(true);
  });
  it.each<[string, Partial<InsertGate>]>([
    ["the build has Song Sync switched off", { songSyncEnabled: false }],
    ["Auto is off", { songSyncAuto: false }],
    ["inserts are off", { songSyncInserts: false }],
    ["a transition was picked", { forcedTransitionId: "echo-out" }],
    ["a transition was rerolled", { rerolledTransitionIds: ["bass-swap"] }],
    ["the genre plan owns the pair", { genreOwnsPair: true }],
  ])("stands aside when %s", (_, over) => {
    expect(insertsAllowed({ ...open, ...over })).toBe(false);
  });
});

describe("measuring", () => {
  const samples = Array.from({ length: 2000 }, (_, i) => (i < 1000 ? (i % 2 ? 0.5 : -0.5) : 0));
  it("finds where a sound has died away, its loudest stretch and its peak", () => {
    const shape = measureSound(samples, 1000);
    expect(shape.audibleSec).toBeCloseTo(1, 6);
    expect(shape.loudRms).toBeCloseTo(0.5, 6);
    expect(shape.peak).toBeCloseTo(0.5, 6);
  });
  it("finds the silence at the front of a file", () => {
    const late = Array.from({ length: 2000 }, (_, i) => (i >= 400 && i < 1400 ? 0.5 : 0));
    expect(measureSound(late, 1000).leadSec).toBeCloseTo(0.395, 6);
    expect(measureSound(samples, 1000).leadSec).toBe(0);
    expect(measureSound(Array(100).fill(0), 1000).leadSec).toBe(0);
  });
  it("reads the level of a stretch from a song's profile, and 0 for a stretch outside the audio", () => {
    const profile = levelProfile(samples, 1000);
    expect(profile.squares).toHaveLength(8);
    expect(profileLevel(profile, 0, 1)).toBeCloseTo(0.5, 6);
    expect(profileLevel(profile, 0, 2)).toBeCloseTo(Math.sqrt(0.125), 6);
    expect(profileLevel(profile, -3, 0.5)).toBeCloseTo(0.5, 6);
    expect(profileLevel(profile, 5, 6)).toBe(0);
    expect(profileLevel(levelProfile([], 1000), 0, 1)).toBe(0);
  });
  it("reads the energy leading into a moment from the waveform", () => {
    expect(energyBefore(analysis(), 200, 100)).toBeCloseTo(1, 6);
    expect(energyBefore(analysis({ waveformPeaks: [] }), 200, 100)).toBe(0.5);
  });
  it("sets a sound's level against the song, and never so loud that it clips", () => {
    expect(soundGain("spinback", { leadSec: 0, audibleSec: 1, loudRms: 0.12, peak: 0.3 }, 0.12)).toBeCloseTo(1.1, 6);
    expect(soundGain("wash", { leadSec: 0, audibleSec: 1, loudRms: 0.12, peak: 0.3 }, 0)).toBeCloseTo(0.8, 6);
    expect(soundGain("riser", { leadSec: 0, audibleSec: 1, loudRms: 0.05, peak: 1 }, 0.12)).toBeCloseTo(0.9, 6);
    expect(soundGain("riser", { leadSec: 0, audibleSec: 1, loudRms: 0, peak: 0 }, 0.12)).toBe(0);
  });
});

describe("pickCut", () => {
  const mapped = analysis({ songMap: songMap() });
  const args = { analysis: mapped, durationSec: 200, notBeforeSec: 60 };

  it("leaves on a phrase line near where the DJ would move on", () => {
    expect(pickCut(args)).toEqual({ sec: 144, onPhrase: true, barSure: true, voiceClear: true });
  });
  it("moves to a phrase line where nobody is singing", () => {
    const cut = pickCut({ ...args, voice: { source: "stem", durationSec: 200, segments: [[143.5, 144.5]] } });
    expect(cut).toMatchObject({ sec: 128, voiceClear: true });
  });
  it("ignores a voice map made from audio of another length", () => {
    expect(pickCut({ ...args, voice: { source: "stem", durationSec: 300, segments: [[143.5, 144.5]] } })?.sec).toBe(144);
  });
  it("takes one of the first bar lines when asked to mix soon", () => {
    const cut = pickCut({ ...args, notBeforeSec: 21, soonest: true });
    expect(cut!.sec).toBeGreaterThanOrEqual(21);
    expect(cut!.sec).toBeLessThanOrEqual(29);
  });
  it("leaves at once when the usual moment has passed, instead of riding to the end", () => {
    const cut = pickCut({ ...args, durationSec: 360, analysis: analysis({ beatGridOffsetSec: 0 }), notBeforeSec: 160 });
    expect(cut!.sec).toBeGreaterThanOrEqual(160);
    expect(cut!.sec).toBeLessThanOrEqual(168);
  });
  it("still finds a line near the very end", () => {
    const cut = pickCut({ ...args, notBeforeSec: 192 });
    expect(cut!.sec).toBeGreaterThanOrEqual(192);
    expect(cut!.sec).toBeLessThanOrEqual(197);
  });
  it("uses the beat grid, and says the bar lines are unsure, without a song map", () => {
    const cut = pickCut({ ...args, analysis: analysis({ beatGridOffsetSec: 0.25 }) });
    expect(cut).toMatchObject({ onPhrase: false, barSure: false });
    expect((cut!.sec - 0.25) % 2).toBeCloseTo(0, 6);
  });
  it("is unsure of the bar lines when the downbeat is a weak guess", () => {
    expect(pickCut({ ...args, analysis: analysis({ songMap: songMap(0.35) }) })?.barSure).toBe(false);
  });
  it("gives up with no room left or no tempo", () => {
    expect(pickCut({ ...args, notBeforeSec: 198 })).toBeNull();
    expect(pickCut({ ...args, analysis: analysis({ fallback: true }) })).toBeNull();
  });
});

describe("pickEntry", () => {
  it("offers an early drop, and a wash entry four bars ahead of it", () => {
    expect(pickEntry(analysis({ dropAtSec: 60 }), 200)).toEqual({ dropSec: 60, startSec: 8, washSec: 52 });
  });
  it("will not throw most of a song away to reach a late drop", () => {
    expect(pickEntry(analysis({ dropAtSec: 120 }), 200)).toEqual({ dropSec: null, startSec: 8, washSec: 8 });
  });
  it("joins on the drop, or the bars ahead of it for a wash", () => {
    const e = { dropSec: 60, startSec: 8, washSec: 52 };
    expect(INSERT_STYLES.map((style) => entryFor(style, e))).toEqual([60, 60, 52]);
    expect(entryFor("riser", { dropSec: null, startSec: 8, washSec: 8 })).toBe(8);
  });
  it("never starts before the song when the drop is very early", () => {
    const e = pickEntry(analysis({ dropAtSec: 4 }), 200);
    expect(e.washSec).toBe(0);
    expect(e.dropSec).toBe(4);
  });
});

const cutAt = (over: Partial<CutPoint> = {}): CutPoint => ({ sec: 144, onPhrase: true, barSure: true, voiceClear: true, ...over });
const withDrop: EntryPoints = { dropSec: 60, startSec: 8, washSec: 48 };
const noDrop: EntryPoints = { dropSec: null, startSec: 8, washSec: 8 };

describe("chooseInsert: the DJ", () => {
  const one = { spinback: [{ id: "s" }], riser: [{ id: "r" }], wash: [{ id: "w" }] };
  const base = { sounds: one, bpmFrom: 100, bpmTo: 128, cut: cutAt(), entry: withDrop, energyAtCut: 0.6, rand: () => 0 };

  it("builds into a drop when the tempo is going up", () => {
    expect(chooseInsert(base)).toMatchObject({ style: "riser", sound: { id: "r" } });
  });
  it("washes out when there is no drop and the tempo is coming down", () => {
    expect(chooseInsert({ ...base, bpmFrom: 128, bpmTo: 100, entry: noDrop })?.style).toBe("wash");
  });
  it("prefers a soft exit when the bar lines are unsure and there is no drop", () => {
    expect(chooseInsert({ ...base, cut: cutAt({ barSure: false }), entry: noDrop })?.style).toBe("wash");
  });
  it("does not play the same style twice running when another fits", () => {
    expect(chooseInsert({ ...base, memory: rememberInsert({ style: null, soundId: {} }, "riser", "r") })?.style).toBe("spinback");
  });
  it("leaves out the long run-up of a riser when asked to mix now", () => {
    expect(chooseInsert({ ...base, quick: true })?.style).toBe("spinback");
  });
  it("keeps to the style the pair calls for, even a riser asked for now or one played last time", () => {
    expect(chooseInsert({ ...base, only: "wash" })?.style).toBe("wash");
    expect(chooseInsert({ ...base, only: "riser", quick: true, memory: { style: "riser", soundId: { riser: "r" } } })).toMatchObject({ style: "riser", sound: { id: "r" } });
    expect(chooseInsert({ ...base, only: "spinback", sounds: { spinback: [], riser: [{ id: "r" }], wash: [] } })).toBeNull();
  });
  it("rotates through the sounds of a style", () => {
    const two = { ...one, riser: [{ id: "r" }, { id: "r2" }] };
    expect(chooseInsert({ ...base, sounds: two, memory: { style: null, soundId: { riser: "r" } } })?.sound.id).toBe("r2");
  });
  it("uses whatever style there is a sound for, and none when there is none", () => {
    expect(chooseInsert({ ...base, sounds: { spinback: [], riser: [], wash: [{ id: "w" }] } })?.style).toBe("wash");
    expect(chooseInsert({ ...base, sounds: { spinback: [], riser: [], wash: [] } })).toBeNull();
    expect(chooseInsert({ ...base, quick: true, sounds: { spinback: [], riser: [{ id: "r" }], wash: [] } })).toBeNull();
  });
});

const input = (style: InsertStyle, over: Partial<EngineerInput> = {}): EngineerInput => ({
  style,
  cut: cutAt(),
  entry: withDrop,
  bpmFrom: 120,
  bpmTo: 90,
  shape: { leadSec: 0, audibleSec: 5.1, loudRms: 0.2, peak: 0.6 },
  levelOut: 0.12,
  levelIn: 0.12,
  levelInBuild: 0.04,
  ...over,
});
const sounding = (audibleSec: number) => ({ shape: { leadSec: 0, audibleSec, loudRms: 0.2, peak: 0.6 } });

describe("engineerInsert: the Audio Engineer", () => {
  it.each(INSERT_STYLES)("%s: the song being left is silent from the cut, and the next one is not heard before it", (style) => {
    const p = engineerInsert(input(style));
    const last = p.out.gain[p.out.gain.length - 1];
    expect(last.value).toBe(0);
    expect(last.atSec).toBeLessThanOrEqual(0);
    expect(p.in.openSec).toBeGreaterThanOrEqual(0);
    expect(p.in.gain[0].atSec).toBe(p.in.openSec);
    expect(p.endSec).toBeGreaterThan(p.in.openSec);
  });

  it.each(INSERT_STYLES)("%s: the performance begins before its first move, and the next deck can roll in time", (style) => {
    const p = engineerInsert(input(style));
    const moves = [p.sound.atSec, p.out.gain[0].atSec, p.echo?.atSec ?? 0, p.in.openSec - p.in.preRollSec];
    for (const at of moves) expect(-p.armSec).toBeLessThan(at);
    expect(p.in.preRollSec).toBeLessThanOrEqual(p.in.entrySec);
  });

  it("spinback: fills whole beats, then drops the next song in on its drop", () => {
    const p = engineerInsert(input("spinback", sounding(1.75)));
    expect(p.sound.atSec).toBe(0);
    expect(p.in.openSec).toBeCloseTo(2, 6);
    expect(p.in.entrySec).toBe(60);
    expect(p.in.preRollSec).toBe(PREROLL_SEC);
  });
  it("spinback: rounds to the beat without leaving a hole after a short sound", () => {
    expect(engineerInsert(input("spinback", sounding(1.1))).in.openSec).toBeCloseTo(1, 6);
    expect(engineerInsert(input("spinback", sounding(5))).in.openSec).toBeCloseTo(3.5, 6);
    expect(engineerInsert(input("spinback", sounding(0.1))).in.openSec).toBeCloseTo(0.5, 6);
  });
  it("spinback: skips the silence at the front of a file, so the spin starts on the cut", () => {
    const p = engineerInsert(input("spinback", { shape: { leadSec: 0.4, audibleSec: 1.4, loudRms: 0.2, peak: 0.6 } }));
    expect(p.sound).toMatchObject({ atSec: 0, offsetSec: 0.4 });
    expect(p.sound.playSec).toBeCloseTo(1, 6);
    expect(p.in.openSec).toBeCloseTo(1, 6);
  });
  it("spinback: plays a long spin through", () => {
    const p = engineerInsert(input("spinback", sounding(3.43)));
    expect(p.in.openSec).toBeCloseTo(3.5, 6);
    expect(p.sound.playSec).toBeCloseTo(3.43, 6);
  });
  it("spinback: comes in after the intro when there is no drop", () => {
    expect(engineerInsert(input("spinback", { entry: noDrop })).in.entrySec).toBe(8);
  });

  it("riser: the sound ends on the cut, where the drop lands, with the low end cleared on the way", () => {
    const p = engineerInsert(input("riser"));
    expect(p.sound.atSec).toBeCloseTo(-5.1, 6);
    expect(p.sound.atSec + p.sound.playSec).toBeCloseTo(0.04, 6);
    expect(p.in.openSec).toBe(0);
    expect(p.in.entrySec).toBe(60);
    expect(Math.min(...p.out.bassDb.map((x) => x.value))).toBe(-18);
    expect(p.out.highpassHz[p.out.highpassHz.length - 1]).toEqual({ atSec: 0, value: 450 });
  });
  it("riser: keeps the end of a long sound, and fits one into a short run-up", () => {
    const long = engineerInsert(input("riser", sounding(12)));
    expect(long.sound.atSec).toBe(-RISER_MAX_SEC);
    expect(long.sound.offsetSec).toBeCloseTo(12 - RISER_MAX_SEC, 6);
    expect(engineerInsert(input("riser", { cut: cutAt({ sec: 3 }) })).sound.atSec).toBeCloseTo(-2, 6);
  });

  it("wash: echoes the last beat and brings the next song up from the cut, four bars before its drop", () => {
    const p = engineerInsert(input("wash"));
    expect(p.echo).toEqual({ atSec: -0.5, delayTimeSec: 0.375, feedback: ECHO_FEEDBACK });
    expect(p.in.openSec).toBe(0);
    expect(p.in.entrySec).toBe(48);
    expect(p.in.bassDb[0].value).toBe(-14);
    expect(p.in.bassDb[p.in.bassDb.length - 1].value).toBe(0);
  });
  it("wash: lifts a quiet build and hands it back at its own level by the drop", () => {
    const p = engineerInsert(input("wash"));
    expect(Math.max(...p.in.gain.map((x) => x.value))).toBeCloseTo(1.78, 6);
    expect(p.in.gain[p.in.gain.length - 1]).toEqual({ atSec: 12, value: 1 });
    expect(p.endSec).toBeGreaterThan(12);
  });
  it.each(INSERT_STYLES)("%s: is not over while its sound is still playing", (style) => {
    for (const entry of [withDrop, noDrop]) {
      const p = engineerInsert(input(style, { entry, bpmTo: 180, ...sounding(7) }));
      expect(p.endSec).toBeGreaterThanOrEqual(p.sound.atSec + p.sound.playSec);
    }
  });
  it.each(INSERT_STYLES)("%s: starts early enough for a player that only looks once a second", (style) => {
    const p = engineerInsert(input(style));
    const firstMove = Math.max(0, -p.sound.atSec, -p.out.gain[0].atSec);
    expect(ARM_MARGIN_SEC).toBeGreaterThan(1.5);
    expect(p.armSec - firstMove).toBeGreaterThan(1);
  });
  it("wash: no lift without a drop, and it waits for the echo to die away", () => {
    const p = engineerInsert(input("wash", { entry: noDrop, bpmTo: 180 }));
    expect(Math.max(...p.in.gain.map((x) => x.value))).toBe(1);
    expect(p.endSec).toBeGreaterThanOrEqual(4);
  });
});

describe("prerollRate: trimming the silently rolling next song onto its mark", () => {
  it("speeds a late song up and slows an early one, only gently", () => {
    expect(prerollRate(-0.02, 1)).toBeCloseTo(1.08, 6);
    expect(prerollRate(0.01, 1)).toBeCloseTo(0.96, 6);
    expect(prerollRate(-1, 1)).toBeCloseTo(1.08, 6);
    expect(prerollRate(1, 1)).toBeCloseTo(0.92, 6);
  });
  it("leaves it alone once it is on the mark", () => {
    expect(prerollRate(0.003, 1)).toBe(1);
  });
  it("does not trim when the ticks are not coming steadily", () => {
    expect(prerollRate(-0.05, 1, false)).toBe(1);
  });
  it("is back to normal speed before the song is heard", () => {
    expect(prerollRate(-0.05, 0.1)).toBe(1);
    expect(prerollRate(-0.05, -1)).toBe(1);
  });
});

class FakeParam implements ParamLike {
  value = 0;
  calls: [string, ...number[]][] = [];
  cancelScheduledValues(t: number) {
    this.calls.push(["cancel", t]);
  }
  setValueAtTime(v: number, t: number) {
    this.calls.push(["set", v, t]);
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.calls.push(["ramp", v, t]);
  }
}

describe("applyInsert: writing it on the audio clock", () => {
  const targets = () => ({
    out: { gain: new FakeParam(), bassDb: new FakeParam(), highpassHz: new FakeParam(), delaySend: new FakeParam(), delayTime: new FakeParam(), feedback: new FakeParam() },
    in: { gain: new FakeParam(), bassDb: new FakeParam() },
  });
  /** The time of every write, which must never run backwards. */
  const times = (p: FakeParam) => p.calls.filter((c) => c[0] !== "cancel").map((c) => c[2]);

  it.each(INSERT_STYLES)("%s: writes in time order, never before now", (style) => {
    const t = targets();
    const plan = engineerInsert(input(style));
    applyInsert(t, plan, 110, 110 - plan.armSec);
    for (const param of [...Object.values(t.out), ...Object.values(t.in)]) {
      const at = times(param);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      for (const when of at) expect(when).toBeGreaterThanOrEqual(110 - plan.armSec);
    }
  });

  it("cuts the playing deck on the line and holds the next one silent until its opening", () => {
    const t = targets();
    applyInsert(t, engineerInsert(input("spinback", sounding(1.75))), 110, 104);
    expect(t.out.gain.calls[t.out.gain.calls.length - 1]).toEqual(["ramp", 0, 110]);
    expect(t.in.gain.calls.slice(0, 3)).toEqual([["cancel", 104], ["set", 0, 104], ["set", 0, 112]]);
    expect(t.in.gain.calls[3]).toEqual(["ramp", 1, 112.008]);
    expect(t.out.delaySend.calls).toEqual([]);
  });

  it("sends one beat into the echo and closes the send on the cut", () => {
    const t = targets();
    applyInsert(t, engineerInsert(input("wash")), 110, 104);
    expect(t.out.delaySend.calls).toEqual([["cancel", 104], ["set", 1, 109.5], ["set", 1, 109.996], ["ramp", 0, 110]]);
    expect(t.out.delayTime.calls[1]).toEqual(["set", 0.375, 109.5]);
  });

  it("holds the filter at its first value from the moment it is written", () => {
    const t = targets();
    applyInsert(t, engineerInsert(input("riser")), 110, 104);
    expect(t.out.highpassHz.calls[1]).toEqual(["set", 20, 104]);
  });

  it("leaves the parameters a style does not use alone", () => {
    const t = targets();
    applyInsert(t, engineerInsert(input("spinback")), 110, 104);
    expect(t.out.bassDb.calls).toEqual([]);
    expect(t.out.highpassHz.calls).toEqual([]);
    expect(t.in.bassDb.calls).toEqual([]);
  });
});

describe("describeInsert", () => {
  const say = (cut: Partial<CutPoint>, style: InsertStyle = "riser") =>
    describeInsert({ plan: engineerInsert(input(style, { cut: cutAt(cut) })), soundName: "Upsweep", why: "the tempo is going up", bpmFrom: 104.2, bpmTo: 128 });

  it("names the style and the moment", () => {
    expect(say({ sec: 151 }).short).toBe("Riser mix at 2:31");
    expect(say({}).full).toMatch(/104 to 128 BPM .* "Upsweep".*phrase line/);
  });
  it("opens with the pair's reason in place of the tempo line", () => {
    const full = describeInsert({ plan: engineerInsert(input("wash")), soundName: "Sweep", why: "slow songs are echoed in and out", lead: "A slow song is in this mix.", bpmFrom: 100, bpmTo: 101 }).full;
    expect(full).toMatch(/^A slow song is in this mix\. DJ: echo wash/);
  });
  it("says so when the bar lines are unsure or a voice is on the cut", () => {
    expect(say({ onPhrase: false, barSure: false, voiceClear: false }).full).toMatch(/uncertain\).*\(a voice is on it\)/);
  });
});
