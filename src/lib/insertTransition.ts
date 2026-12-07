// Insert transitions: for two songs too far apart in tempo to morph, the playing song stops on a bar line, a transition sound (a spinback, a riser or
// an echo wash) carries the change, and the next song comes in. Only one song is ever audible. Two roles work it out together:
//  - the DJ chooses which of the three styles suits this pair, and which sound;
//  - the Audio Engineer chooses where to cut and where to come in, sets the timing against the beat, matches the levels and works the EQ.
// Pure: DualDeckStage.tsx owns the audio and runs the plan on the audio clock.
import type { TrackAnalysis } from "@/lib/audio-analysis";
import { camelotCompatibility, trustedCamelot } from "@/lib/camelot";
import type { ParamLike } from "@/lib/djEq";
import { beatLengthSec, nextBoundary } from "@/lib/djMoves";
import { detectAbruptEnding, ECHO_FEEDBACK, entryPoint } from "@/lib/echoOut";
import { MAX_ACTIVE_PLAY_SEC } from "@/lib/mix-engine";
import { isPhraseGridTrustworthy } from "@/lib/song-map";
import { bestTempoRatio, MIN_TEMPO_CONFIDENCE_FOR_TRUST } from "@/lib/tempoRatio";
import type { VoiceMap } from "@/lib/voiceMap";
import type { FxSound } from "@/types/music";

export type InsertStyle = "spinback" | "riser" | "wash";
export const INSERT_STYLES: readonly InsertStyle[] = ["spinback", "riser", "wash"];
export const INSERT_STYLE_NAMES: Record<InsertStyle, string> = { spinback: "Spinback", riser: "Riser", wash: "Echo wash" };

/** A tag that marks an FX sound as a transition insert of one style. It wins over anything the name suggests. */
export const INSERT_TAGS: Record<InsertStyle, string> = { spinback: "insert-spinback", riser: "insert-riser", wash: "insert-wash" };

/** Longer sounds are loops or songs, not something to carry a change. */
export const INSERT_MAX_SOUND_SEC = 16;

/** A pair further apart in tempo than this (after allowing half and double time) gets a sound insert: morphing it would bend a song audibly. */
export const HARD_PAIR_RATE_DELTA = 0.12;

export const RISER_MAX_SEC = 8;
export const SPIN_MAX_SEC = 3.6;
export const WASH_MAX_SEC = 7;
/** The next song starts playing silently this long before it is heard, so it can be put exactly on its entry point. */
export const PREROLL_SEC = 1.5;
/** While the next song rolls silently it is trimmed onto its mark with a small speed change; further out than this it is moved there instead. */
export const PREROLL_SEEK_SEC = 0.08;
/** The speed is back to normal this long before the song is heard. */
const TRIM_DONE_SEC = 0.12;
const TRIM_CLOSE_ENOUGH_SEC = 0.004;
const TRIM_TIME_SEC = 0.25;
const TRIM_MAX = 0.08;
/** Room between the start of the performance and its first sound: the player looks twice a second, and about once a second in a background tab. */
export const ARM_MARGIN_SEC = 1.7;
/** The echo needs this long after the cut to die away before the outgoing deck is reset. */
const ECHO_TAIL_SEC = 4.2;
const MAX_END_SEC = 24;
const FALLBACK_SONG_LEVEL = 0.12;

/** The style a sound can serve as: by its insert tag, else, for a sound filed as a Transition, by what its name says. */
export function insertStyleOf(fx: Pick<FxSound, "name" | "tags" | "category" | "durationSec">): InsertStyle | null {
  if (!(fx.durationSec > 0) || fx.durationSec > INSERT_MAX_SOUND_SEC) return null;
  const tags = fx.tags.map((t) => t.trim().toLowerCase());
  const tagged = INSERT_STYLES.find((style) => tags.includes(INSERT_TAGS[style]));
  if (tagged) return tagged;
  if (fx.category !== "transition") return null;
  const words = ` ${fx.name.toLowerCase().replace(/[^a-z]+/g, " ")} `;
  if (/ (spin|spinback|backspin|rewind) /.test(words)) return "spinback";
  if (/ (riser|rise|upsweep|uplifter) /.test(words)) return "riser";
  if (/ (sweep|wash|downlifter) /.test(words)) return "wash";
  return null;
}

export function insertSoundsByStyle<T extends Pick<FxSound, "name" | "tags" | "category" | "durationSec">>(library: readonly T[]): Record<InsertStyle, T[]> {
  const out: Record<InsertStyle, T[]> = { spinback: [], riser: [], wash: [] };
  for (const fx of library) {
    const style = insertStyleOf(fx);
    if (style) out[style].push(fx);
  }
  return out;
}

type TempoFields = Pick<TrackAnalysis, "bpm" | "bpmConfidence" | "fallback">;

const tempoTrusted = (a: TempoFields) => !a.fallback && a.bpm > 0 && a.bpmConfidence >= MIN_TEMPO_CONFIDENCE_FOR_TRUST;

/** How far apart the two tempos are (0.2 = 20%), or null when either song's tempo is not sure enough to place a bar line by. */
export function pairTempoGap(a: TempoFields, b: TempoFields): number | null {
  if (!tempoTrusted(a) || !tempoTrusted(b)) return null;
  return Math.abs(bestTempoRatio(a.bpm, b.bpm) - 1);
}

export function isHardPair(a: TempoFields, b: TempoFields): boolean {
  const gap = pairTempoGap(a, b);
  return gap != null && gap > HARD_PAIR_RATE_DELTA;
}

// ---- Pace: songs a person has labelled slow, middle or energetic with a tag are mixed by that label instead of by tempo gap alone ----

export type Pace = "slow" | "middle" | "energetic";
export const PACE_TAGS: Record<Pace, string> = { slow: "pace-slow", middle: "pace-middle", energetic: "pace-energetic" };

/** Two labelled songs fade into each other only when their tempos are at least this close (after allowing half and double time) and their keys fit. */
export const FADE_MAX_TEMPO_GAP = 0.06;

export function paceOf(tags: readonly string[] | null | undefined): Pace | null {
  const have = (tags ?? []).map((t) => t.trim().toLowerCase());
  // slow wins over a leftover second label, then energetic
  return (["slow", "energetic", "middle"] as const).find((pace) => have.includes(PACE_TAGS[pace])) ?? null;
}

type MixSide = { tags?: readonly string[] | null; analysis: TempoFields & Pick<TrackAnalysis, "camelotKey" | "keyConfidence"> };

/** The sound a pair is to be mixed with. All null: two unlabelled songs too far apart to morph, where the DJ picks. */
export interface PairInsert {
  only: InsertStyle | null;
  lead: string | null;
  why: string | null;
}

const NOT_CLOSE = "Tempo and key aren't close enough to fade.";

/**
 * Whether this pair is mixed with a sound, and which. Null: no sound, so the ordinary path (the Song Sync morph and fade) has it.
 * With both songs labelled: a slow song on either side is echoed; otherwise close tempo and compatible keys fade; otherwise an energetic next song
 * gets a spinback into it and any other a riser. Unlabelled songs get a sound only when too far apart to morph.
 */
export function pairInsert(from: MixSide, to: MixSide): PairInsert | null {
  const gap = pairTempoGap(from.analysis, to.analysis);
  if (gap == null) return null; // no sure tempo: no bar line to cut on
  const a = paceOf(from.tags);
  const b = paceOf(to.tags);
  if (!a || !b) return isHardPair(from.analysis, to.analysis) ? { only: null, lead: null, why: null } : null;
  if (a === "slow" || b === "slow") return { only: "wash", lead: "A slow song is in this mix.", why: "slow songs are echoed in and out" };
  const keyA = trustedCamelot(from.analysis.camelotKey, from.analysis.keyConfidence);
  const keyB = trustedCamelot(to.analysis.camelotKey, to.analysis.keyConfidence);
  if (gap <= FADE_MAX_TEMPO_GAP && camelotCompatibility(keyA, keyB) > 0) return null;
  return b === "energetic"
    ? { only: "spinback", lead: NOT_CLOSE, why: "the next song is energetic" }
    : { only: "riser", lead: NOT_CLOSE, why: "it builds into the next song" };
}

/** Whether there is a sound to play for it: one of the style it calls for, or of any style when the DJ picks. */
export function hasSoundFor(pairing: PairInsert, sounds: Record<InsertStyle, readonly unknown[]>): boolean {
  return pairing.only ? sounds[pairing.only].length > 0 : INSERT_STYLES.some((style) => sounds[style].length > 0);
}

/** What the listener has set for the coming mix, as far as it bears on inserts. */
export interface InsertGate {
  /** The build's Song Sync switch (SONG_SYNC_ENABLED): off removes the whole feature, inserts included, and hides the panel that could turn them off. */
  songSyncEnabled: boolean;
  /** Song Sync "Auto": off means the ordinary transitions run. */
  songSyncAuto: boolean;
  songSyncInserts: boolean;
  /** A transition picked, or rerolled, for this mix: the listener asked for an ordinary one. */
  forcedTransitionId: string | null;
  rerolledTransitionIds: readonly string[];
  /** The genre plan chose a style the player performs itself for this pair (genrePlanSkipsSongSync). */
  genreOwnsPair: boolean;
}

export function insertsAllowed(gate: InsertGate): boolean {
  return gate.songSyncEnabled && gate.songSyncAuto && gate.songSyncInserts && !gate.forcedTransitionId && gate.rerolledTransitionIds.length === 0 && !gate.genreOwnsPair;
}

// ---------------------------------------------------------------------------
// The Audio Engineer: measuring
// ---------------------------------------------------------------------------

export interface SoundShape {
  /** Silence at the front of the file, before the sound is heard. */
  leadSec: number;
  /** Where the sound has died away. */
  audibleSec: number;
  /** The RMS of its loudest tenth of a second. */
  loudRms: number;
  /** Its highest sample. */
  peak: number;
}

export function measureSound(samples: ArrayLike<number>, sampleRate: number): SoundShape {
  const win = Math.max(1, Math.round(sampleRate * 0.1));
  const levels: number[] = [];
  let peak = 0;
  for (let start = 0; start < samples.length; start += win) {
    const end = Math.min(samples.length, start + win);
    let sum = 0;
    for (let i = start; i < end; i++) {
      const v = samples[i];
      sum += v * v;
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    levels.push(Math.sqrt(sum / (end - start)));
  }
  const loudRms = levels.reduce((m, v) => Math.max(m, v), 0);
  let last = levels.length - 1;
  while (last > 0 && levels[last] <= loudRms * 0.05) last--;
  let first = 0;
  while (first < samples.length && !(Math.abs(samples[first]) > peak * 0.05)) first++;
  // a few milliseconds are kept ahead of the first sound so its attack is whole
  const leadSec = first < samples.length ? Math.max(0, first / sampleRate - 0.005) : 0;
  return { leadSec, audibleSec: Math.min(samples.length, (last + 1) * win) / sampleRate, loudRms, peak };
}

/** A song's level through time (the mean square of each short stretch): small enough to keep, so its audio is decoded once however often a mix is planned. */
export interface LevelProfile {
  stepSec: number;
  squares: Float32Array;
}

export function levelProfile(samples: ArrayLike<number>, sampleRate: number, stepSec = 0.25): LevelProfile {
  const win = Math.max(1, Math.round(sampleRate * stepSec));
  const squares = new Float32Array(Math.ceil(samples.length / win));
  for (let n = 0; n < squares.length; n++) {
    const start = n * win;
    const end = Math.min(samples.length, start + win);
    let sum = 0;
    for (let i = start; i < end; i++) sum += samples[i] * samples[i];
    squares[n] = sum / (end - start);
  }
  return { stepSec: win / sampleRate, squares };
}

/** The RMS of a stretch of a song, 0 when the stretch holds nothing. */
export function profileLevel(profile: LevelProfile, fromSec: number, toSec: number): number {
  const start = Math.max(0, Math.floor(fromSec / profile.stepSec + 1e-6));
  const end = Math.min(profile.squares.length, Math.ceil(toSec / profile.stepSec - 1e-6));
  if (end <= start) return 0;
  let sum = 0;
  for (let i = start; i < end; i++) sum += profile.squares[i];
  return Math.sqrt(sum / (end - start));
}

// ---------------------------------------------------------------------------
// The Audio Engineer: where to leave one song and join the next
// ---------------------------------------------------------------------------

export interface CutPoint {
  /** Seconds into the playing song. */
  sec: number;
  /** On an eight-bar phrase line. */
  onPhrase: boolean;
  /** The song's bar lines are known well enough for a hard stop. */
  barSure: boolean;
  /** Nobody is singing across the cut (true too when there is no voice map to say). */
  voiceClear: boolean;
}

function voicedAt(voice: VoiceMap | null | undefined, durationSec: number, atSec: number): boolean {
  if (!voice || Math.abs(voice.durationSec - durationSec) > durationSec * 0.02) return false;
  return voice.segments.some(([a, b]) => b > atSec - 0.15 && a < atSec + 0.15);
}

/**
 * The bar line to leave the playing song on, at or after `notBeforeSec`: near where the DJ would normally move on, preferring a phrase line where nobody
 * is mid-word and the song still has its energy. With `soonest` (Mix Now), or once that usual moment has passed, the first good line. Null when there is
 * no tempo or no room left.
 */
export function pickCut(args: { analysis: TrackAnalysis; durationSec: number; notBeforeSec: number; voice?: VoiceMap | null; soonest?: boolean }): CutPoint | null {
  const { analysis, durationSec, notBeforeSec, voice, soonest } = args;
  if (analysis.fallback || !(analysis.bpm > 0) || !(durationSec > 0)) return null;
  const lastLoud = detectAbruptEnding(analysis, durationSec).lastLoudSec ?? durationSec;
  const end = Math.min(lastLoud - 1, durationSec - 3);
  if (!(end >= notBeforeSec)) return null;

  const map = analysis.songMap;
  const trusted = isPhraseGridTrustworthy(map);
  const barSec = 4 * beatLengthSec(analysis.bpm);
  let bars: number[];
  if (trusted) bars = map.downbeats;
  else {
    bars = [];
    const first = analysis.beatGridOffsetSec + Math.max(0, Math.ceil((notBeforeSec - analysis.beatGridOffsetSec) / barSec)) * barSec;
    for (let t = first; t <= end; t += barSec) bars.push(t);
  }
  const phrases = trusted ? (map.phrases?.bars8 ?? []) : [];
  const onPhrase = (t: number) => phrases.some((p) => Math.abs(p - t) < 0.05);
  const barSure = trusted && map.downbeatConfidence >= 0.5;

  const usual = Math.min(MAX_ACTIVE_PLAY_SEC, end);
  // past the usual moment the song has had its play, so it is left at once rather than ridden to its end
  const asap = soonest || notBeforeSec > usual;
  const inRange = (from: number, to: number) => bars.filter((t) => t >= from - 1e-6 && t <= to + 1e-6);
  let candidates = asap ? inRange(notBeforeSec, Math.min(end, notBeforeSec + 4 * barSec)) : inRange(Math.max(notBeforeSec, usual - 40), usual);
  if (candidates.length === 0) candidates = inRange(notBeforeSec, end).slice(0, 8);
  if (candidates.length === 0) return null;

  const score = (t: number) => {
    const energy = energyBefore(analysis, durationSec, t);
    const distance = asap ? t - notBeforeSec : usual - t;
    return (onPhrase(t) ? 3 : 0) + (voicedAt(voice, durationSec, t) ? 0 : 2.5) + (energy >= 0.4 ? 1 : 0) - distance / (asap ? barSec : 20);
  };
  const sec = candidates.reduce((best, t) => (score(t) > score(best) ? t : best), candidates[0]);
  return { sec, onPhrase: onPhrase(sec), barSure, voiceClear: !voicedAt(voice, durationSec, sec) };
}

/** 0-1 loudness of the couple of seconds leading up to a moment, against the song's loudest (waveform peaks). */
export function energyBefore(analysis: Pick<TrackAnalysis, "waveformPeaks">, durationSec: number, atSec: number): number {
  const peaks = analysis.waveformPeaks;
  if (peaks.length === 0 || !(durationSec > 0)) return 0.5;
  const from = Math.max(0, Math.floor(((atSec - 2) / durationSec) * peaks.length));
  const to = Math.min(peaks.length, Math.max(from + 1, Math.ceil((atSec / durationSec) * peaks.length)));
  const slice = peaks.slice(from, to);
  const top = peaks.reduce((m, v) => Math.max(m, v), 0);
  if (slice.length === 0 || top <= 0) return 0.5;
  return slice.reduce((a, b) => a + b, 0) / slice.length / top;
}

export interface EntryPoints {
  /** The next song's drop or chorus, when it has one early enough to jump to. */
  dropSec: number | null;
  /** Its first bar line after the intro. */
  startSec: number;
  /** Where an echo wash joins it: four bars ahead of the drop, so the song arrives at it. */
  washSec: number;
}

/** A drop later than this, or past this share of the song, would throw away too much of it. */
const DROP_LATEST_SEC = 90;
const DROP_LATEST_SHARE = 0.45;

export function pickEntry(analysis: TrackAnalysis, durationSec: number): EntryPoints {
  const entry = entryPoint(analysis, durationSec);
  const startSec = Math.max(0, nextBoundary(analysis, analysis.energyOnsetSec, "bar") ?? analysis.energyOnsetSec);
  const dropSec = entry.kind === "peak" && entry.sec <= Math.min(DROP_LATEST_SEC, durationSec * DROP_LATEST_SHARE) ? Math.max(0, entry.sec) : null;
  if (dropSec == null) return { dropSec, startSec, washSec: startSec };
  const fourBefore = dropSec - 16 * beatLengthSec(analysis.bpm);
  const snapped = fourBefore <= 0 ? null : nextBoundary(analysis, fourBefore - 0.1, "bar");
  const washSec = Math.max(0, snapped != null && snapped < dropSec ? snapped : (nextBoundary(analysis, 0, "bar") ?? 0));
  return { dropSec, startSec, washSec: Math.min(washSec, dropSec) };
}

/** Where the next song is joined for a style. */
export function entryFor(style: InsertStyle, entry: EntryPoints): number {
  return style === "wash" ? entry.washSec : (entry.dropSec ?? entry.startSec);
}

// ---------------------------------------------------------------------------
// The DJ: which style, which sound
// ---------------------------------------------------------------------------

export interface InsertMemory {
  style: InsertStyle | null;
  soundId: Partial<Record<InsertStyle, string>>;
}

export const NO_INSERT_MEMORY: InsertMemory = { style: null, soundId: {} };

export function chooseInsert<T extends Pick<FxSound, "id">>(args: {
  sounds: Record<InsertStyle, T[]>;
  bpmFrom: number;
  bpmTo: number;
  cut: CutPoint;
  entry: EntryPoints;
  energyAtCut: number;
  memory?: InsertMemory;
  /** Mix Now: a riser's long run-up is left out (unless the pair calls for one). */
  quick?: boolean;
  /** The style this pair calls for (see pairInsert): only its sounds are considered. */
  only?: InsertStyle | null;
  rand?: () => number;
}): { style: InsertStyle; sound: T; why: string } | null {
  const { sounds, bpmFrom, bpmTo, cut, entry, energyAtCut, only } = args;
  const memory = args.memory ?? NO_INSERT_MEMORY;
  const rand = args.rand ?? Math.random;
  const available = INSERT_STYLES.filter((s) => sounds[s].length > 0 && (only ? s === only : !(args.quick && s === "riser")));
  if (available.length === 0) return null;
  const drop = entry.dropSec != null;
  const faster = bpmTo > bpmFrom * 1.05;
  const slower = bpmTo < bpmFrom * 0.95;
  const scored = available.map((style) => {
    let score = 1;
    const reasons: string[] = [];
    const add = (points: number, reason?: string) => {
      score += points;
      if (reason && points > 0) reasons.push(reason);
    };
    if (style === "riser") {
      add(drop ? 2 : 0, "the next song has a drop to build into");
      add(faster ? 1 : 0, "the tempo is going up");
    } else if (style === "spinback") {
      add(drop ? 1.5 : 0, "the next song can hit straight on its drop");
      add(energyAtCut >= 0.75 ? 1 : 0, "this one is at full energy");
      add(slower ? 0.5 : 0, "the tempo is coming down");
      add(cut.barSure ? 0 : -1);
    } else {
      add(drop ? 0 : 2, "the next song has no clear drop");
      add(slower ? 1 : 0, "the tempo is coming down");
      add(energyAtCut < 0.5 ? 1 : 0, "this one has settled down");
      add(cut.barSure ? 0 : 1.5, "a soft exit suits uncertain bar lines");
    }
    if (memory.style === style) add(-2.5);
    return { style, score: score + rand() * 0.5, why: reasons[0] ?? "a change from the last mix" };
  });
  const best = scored.reduce((a, b) => (b.score > a.score ? b : a));
  const pool = sounds[best.style];
  const fresh = pool.length > 1 ? pool.filter((fx) => fx.id !== memory.soundId[best.style]) : pool;
  const sound = fresh[Math.min(fresh.length - 1, Math.floor(rand() * fresh.length))];
  return { style: best.style, sound, why: best.why };
}

export function rememberInsert(memory: InsertMemory, style: InsertStyle, soundId: string): InsertMemory {
  return { style, soundId: { ...memory.soundId, [style]: soundId } };
}

// ---------------------------------------------------------------------------
// The Audio Engineer: the performance
// ---------------------------------------------------------------------------

/** A value at a time, in seconds from the cut (negative = before it). A list holds its first value until its first time, then ramps in straight lines. */
export interface Point {
  atSec: number;
  value: number;
}

export interface InsertPlan {
  style: InsertStyle;
  cut: CutPoint;
  /** How long before the cut the performance has to begin. */
  armSec: number;
  /** When, after the cut, the outgoing deck can be released and the next song is the playing one. */
  endSec: number;
  sound: { atSec: number; offsetSec: number; playSec: number; fadeOutSec: number; gain: number };
  out: { gain: Point[]; bassDb: Point[]; highpassHz: Point[] };
  echo: { atSec: number; delayTimeSec: number; feedback: number } | null;
  in: { openSec: number; entrySec: number; preRollSec: number; gain: Point[]; bassDb: Point[] };
}

export interface EngineerInput {
  style: InsertStyle;
  cut: CutPoint;
  entry: EntryPoints;
  bpmFrom: number;
  bpmTo: number;
  shape: SoundShape;
  /** Measured RMS of the playing song just before the cut, and of the next song at its drop (or start) and in the stretch before the drop. 0 = unknown. */
  levelOut: number;
  levelIn: number;
  levelInBuild: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** How loud the sound plays: its loudest moment against the song it leaves, never loud enough to clip. */
const SOUND_LEVEL: Record<InsertStyle, number> = { spinback: 1.1, riser: 1.1, wash: 0.8 };

export function soundGain(style: InsertStyle, shape: SoundShape, levelOut: number): number {
  if (!(shape.loudRms > 0)) return 0;
  const wanted = ((levelOut > 0 ? levelOut : FALLBACK_SONG_LEVEL) * SOUND_LEVEL[style]) / shape.loudRms;
  return Math.min(clamp(wanted, 0.05, 4), shape.peak > 0 ? 0.9 / shape.peak : 4);
}

export function engineerInsert(input: EngineerInput): InsertPlan {
  const { style, cut, entry, shape } = input;
  const beat = beatLengthSec(input.bpmFrom);
  const barIn = 4 * beatLengthSec(input.bpmTo);
  const gain = soundGain(style, shape, input.levelOut);
  const hardIn = (at: number): Point[] => [{ atSec: at, value: 1 }];
  const hardOut: Point[] = [
    { atSec: -0.012, value: 1 },
    { atSec: 0, value: 0 },
  ];

  let sound: InsertPlan["sound"];
  let out: InsertPlan["out"];
  let echo: InsertPlan["echo"] = null;
  let incoming: Omit<InsertPlan["in"], "preRollSec">;
  let endSec: number;

  if (style === "spinback") {
    // The sound fills a whole number of the outgoing song's beats, so the next song lands in time with what was just playing.
    const heard = Math.max(0, shape.audibleSec - shape.leadSec);
    const most = Math.max(1, Math.floor(SPIN_MAX_SEC / beat));
    let beats = clamp(Math.round(heard / beat), 1, most);
    if (beats > 1 && beats * beat - heard > 0.35) beats -= 1;
    const length = beats * beat;
    // started past any silence at the front of the file, so the spin begins on the cut
    sound = { atSec: 0, offsetSec: shape.leadSec, playSec: Math.min(heard, length + 0.06), fadeOutSec: 0.06, gain };
    out = { gain: hardOut, bassDb: [], highpassHz: [] };
    incoming = { openSec: length, entrySec: entryFor(style, entry), gain: hardIn(length), bassDb: [] };
    endSec = length + 0.6;
  } else if (style === "riser") {
    // The sound ends exactly on the cut, where the next song's drop lands.
    const length = Math.max(0.2, Math.min(shape.audibleSec, RISER_MAX_SEC, cut.sec - 1));
    const fade = Math.max(length, 2 * beat);
    sound = { atSec: -length, offsetSec: Math.max(0, shape.audibleSec - length), playSec: length + 0.04, fadeOutSec: 0.04, gain };
    out = {
      gain: [
        { atSec: -fade, value: 1 },
        { atSec: -beat, value: 0.3 },
        { atSec: 0, value: 0 },
      ],
      // the engineer clears the low end out of the playing song so the riser and the drop have it
      bassDb: [
        { atSec: -Math.min(4 * beat, fade), value: 0 },
        { atSec: -Math.min(2 * beat, fade / 2), value: -18 },
      ],
      highpassHz: [
        { atSec: -fade, value: 20 },
        { atSec: 0, value: 450 },
      ],
    };
    incoming = { openSec: 0, entrySec: entryFor(style, entry), gain: hardIn(0), bassDb: [] };
    endSec = 0.6;
  } else {
    // The last beat is echoed away while the sweep covers it, and the next song is already coming up underneath: no silence between them.
    sound = { atSec: -beat / 2, offsetSec: 0, playSec: Math.min(shape.audibleSec, WASH_MAX_SEC), fadeOutSec: Math.min(1.2, shape.audibleSec / 3), gain };
    out = { gain: hardOut, bassDb: [], highpassHz: [] };
    echo = { atSec: -beat, delayTimeSec: Math.min(0.95, 0.75 * beat), feedback: ECHO_FEEDBACK };
    const drop = entry.dropSec != null && entry.dropSec > entry.washSec ? entry.dropSec - entry.washSec : null;
    const fadeIn = Math.min(clamp(2 * barIn, 2.5, 6), drop != null ? Math.max(1.5, drop) : Infinity);
    // a quiet build is lifted (by up to 5 dB) and handed back at its own level by the drop
    const lift = drop != null && drop > fadeIn && input.levelIn > 0 && input.levelInBuild > 0 ? clamp((0.75 * input.levelIn) / input.levelInBuild, 1, 1.78) : 1;
    const gainIn: Point[] = [
      { atSec: 0, value: 0.3 * lift },
      { atSec: fadeIn, value: lift },
    ];
    if (lift > 1 && drop != null) {
      const down = Math.min(MAX_END_SEC - 0.2, drop);
      if (down - barIn > fadeIn) gainIn.push({ atSec: down - barIn, value: lift });
      gainIn.push({ atSec: Math.max(down, fadeIn + 0.05), value: 1 });
    }
    incoming = {
      openSec: 0,
      entrySec: entryFor(style, entry),
      gain: gainIn,
      // its bass waits until the echo has cleared
      bassDb: [
        { atSec: 0, value: -14 },
        { atSec: fadeIn / 2, value: -14 },
        { atSec: fadeIn, value: 0 },
      ],
    };
    // the mix is not over until the sweep has finished, so a pause can still silence it
    endSec = Math.min(MAX_END_SEC, Math.max(ECHO_TAIL_SEC, gainIn[gainIn.length - 1].atSec + 0.1, sound.atSec + sound.playSec + 0.05));
  }

  const preRollSec = Math.min(PREROLL_SEC, incoming.entrySec);
  const firstMove = Math.min(0, sound.atSec, out.gain[0]?.atSec ?? 0, out.bassDb[0]?.atSec ?? 0, echo?.atSec ?? 0, incoming.openSec - preRollSec);
  return { style, cut, armSec: -firstMove + ARM_MARGIN_SEC, endSec, sound, out, echo, in: { ...incoming, preRollSec } };
}

/**
 * The playback rate for the silently rolling next song, given how far ahead of its mark it is (negative = behind) and how long until it is heard.
 * 1 once it is on the mark, always 1 close to the opening, and 1 unless the ticks are coming steadily: in a background tab a trim would be held
 * for a second or more, into the song.
 */
export function prerollRate(errorSec: number, untilOpenSec: number, steady = true): number {
  if (!steady || !(untilOpenSec > TRIM_DONE_SEC) || !(Math.abs(errorSec) > TRIM_CLOSE_ENOUGH_SEC)) return 1;
  return clamp(1 - errorSec / TRIM_TIME_SEC, 1 - TRIM_MAX, 1 + TRIM_MAX);
}

// ---------------------------------------------------------------------------
// Writing it on the audio clock
// ---------------------------------------------------------------------------

function writePoints(param: ParamLike, points: readonly Point[], cutCtx: number, now: number): void {
  if (points.length === 0) return;
  param.cancelScheduledValues(now);
  // held from now, so a filter switched on early doesn't sit at whatever it was last left at
  param.setValueAtTime(points[0].value, now);
  let at = Math.max(now + 0.001, cutCtx + points[0].atSec);
  param.setValueAtTime(points[0].value, at);
  for (const point of points.slice(1)) {
    at = Math.max(at + 0.001, cutCtx + point.atSec);
    param.linearRampToValueAtTime(point.value, at);
  }
}

export interface InsertTargets {
  out: { gain: ParamLike; bassDb: ParamLike; highpassHz: ParamLike; delaySend: ParamLike; delayTime: ParamLike; feedback: ParamLike };
  in: { gain: ParamLike; bassDb: ParamLike };
}

/** Schedules both decks' moves around a cut that falls at `cutCtx` on the audio clock. The incoming deck is silent until its own opening. */
export function applyInsert(targets: InsertTargets, plan: InsertPlan, cutCtx: number, now: number): void {
  writePoints(targets.out.gain, plan.out.gain, cutCtx, now);
  writePoints(targets.out.bassDb, plan.out.bassDb, cutCtx, now);
  writePoints(targets.out.highpassHz, plan.out.highpassHz, cutCtx, now);
  if (plan.echo) {
    const start = Math.max(now, cutCtx + plan.echo.atSec);
    targets.out.delayTime.cancelScheduledValues(now);
    targets.out.delayTime.setValueAtTime(plan.echo.delayTimeSec, start);
    targets.out.feedback.cancelScheduledValues(now);
    targets.out.feedback.setValueAtTime(plan.echo.feedback, start);
    targets.out.delaySend.cancelScheduledValues(now);
    targets.out.delaySend.setValueAtTime(1, start);
    targets.out.delaySend.setValueAtTime(1, Math.max(start, cutCtx - 0.004));
    targets.out.delaySend.linearRampToValueAtTime(0, Math.max(start + 0.001, cutCtx));
  }
  targets.in.gain.cancelScheduledValues(now);
  targets.in.gain.setValueAtTime(0, now);
  const [first, ...rest] = plan.in.gain;
  let at = Math.max(now + 0.001, cutCtx + first.atSec);
  // opened over a few milliseconds: a step straight to a level would click
  targets.in.gain.setValueAtTime(0, at);
  at += 0.008;
  targets.in.gain.linearRampToValueAtTime(first.value, at);
  for (const point of rest) {
    at = Math.max(at + 0.001, cutCtx + point.atSec);
    targets.in.gain.linearRampToValueAtTime(point.value, at);
  }
  writePoints(targets.in.bassDb, plan.in.bassDb, cutCtx, now);
}

const clockText = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

/** What the DJ and the Engineer say about a planned mix. */
export function describeInsert(args: { plan: InsertPlan; soundName: string; why: string; bpmFrom: number; bpmTo: number; lead?: string | null }): { short: string; full: string } {
  const { plan, soundName, why, bpmFrom, bpmTo } = args;
  const lead = args.lead ?? `${Math.round(bpmFrom)} to ${Math.round(bpmTo)} BPM is too far to morph.`;
  const name = INSERT_STYLE_NAMES[plan.style];
  const line = plan.cut.onPhrase ? "phrase line" : plan.cut.barSure ? "bar line" : "beat grid (bar lines uncertain)";
  const entry = plan.style === "wash" ? "brings the next song up under the echo" : "drops the next song in";
  return {
    short: `${name} mix at ${clockText(plan.cut.sec)}`,
    full: `${lead} DJ: ${name.toLowerCase()} with "${soundName}", ${why}. Engineer: cuts on the ${line} at ${clockText(plan.cut.sec)}${plan.cut.voiceClear ? "" : " (a voice is on it)"} and ${entry}.`,
  };
}
