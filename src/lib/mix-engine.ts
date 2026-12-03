import type { Track } from "@/types/music";
import { genreFamilies } from "@/data/styles";
import { transitions, type TransitionCategory, type TransitionEntry } from "@/data/transitions";
import type { TrackAnalysis } from "@/lib/audio-analysis";
import { resolveHotCues, upcomingDropCueAtSec } from "@/lib/hot-cues";
import { snapToBeatGrid } from "@/lib/beat-grid";
import { alignEntryToBar, songMapMatchesBpm } from "@/lib/phrase-align";
import { estimateStructuralCues } from "@/lib/structural-estimate";
import { TRANSITION_FX_ENABLED } from "@/lib/transitionFx";
import { bestTempoRatio } from "@/lib/tempoRatio";
import { camelotCompatibility, MIN_KEY_CONFIDENCE_FOR_SCORING } from "@/lib/camelot";
import { GENRE_TRANSITIONS_ENABLED } from "@/lib/featureFlags";
import { adjustPlanArgsForGenrePlan, planMatchesPair, type PairGenrePlan } from "@/lib/genrePlanApply";

export { snapToBeatGrid } from "@/lib/beat-grid";

export const MIN_CROSSFADE_SEC = 3;
export const MAX_CROSSFADE_SEC = 30;
export const AUTO_DJ_OFF_FADE_SEC = 3;
/** Auto-DJ never lets a track ride past this much active playback before forcing a transition into the next queued track, regardless of the file's real length. */
export const MAX_ACTIVE_PLAY_SEC = 150;
/**
 * Auto-DJ won't reach for an *opportunistic* early transition (Double Drop,
 * Breakdown Mixing) before this much active playback — a floor, not a
 * ceiling, so a track always gets a minimum amount of airtime before the
 * engine starts looking for an excuse to leave it. Deliberately doesn't gate
 * the "near natural end" trigger: a track shorter than this floor still has
 * to be allowed to transition out before it runs out, and doesn't gate the
 * MAX_ACTIVE_PLAY_SEC ceiling either, since that's already well above this.
 * Manual "Mix Now" is a separate code path entirely and always stays instant.
 */
export const MIN_ACTIVE_PLAY_SEC = 90;

/** How long a track fades in from silence when it starts outside of a transition (a direct pick, or the very first track of a session) — avoids an abrupt full-volume start. */
export const TRACK_FADE_IN_SEC = 1.5;
/** How long the last track in the queue fades out before its natural end, since there's nothing queued to transition into. */
export const TRACK_FADE_OUT_SEC = 2.5;

/** How close (fractional, after best-octave adjustment) two BPMs need to be to tempo-sync, roughly a real turntable's pitch-fader range. */
export const TEMPO_SYNC_MAX_DELTA = 0.08;

/**
 * How confident the tempo estimate needs to be before we bet a
 * precision-dependent technique (a blend, an EQ mix, a tempo ramp) on it.
 * This is stricter than audio-analysis's own MIN_TEMPO_CONFIDENCE (0.15,
 * which only decides "is this real data or the 120 BPM fallback") —
 * two tracks that *both* fell back to that same neutral 120 would
 * otherwise read as a perfect bpmDelta-of-0 tempo match and get blended,
 * even though nothing about their real tempos is actually known.
 */
export const MIN_TEMPO_CONFIDENCE_FOR_TRUST = 0.35;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Equal-power crossfade curve: outGain^2 + inGain^2 stays constant at 1. */
export function equalPowerGains(progress: number): { outGain: number; inGain: number } {
  const p = clamp(progress, 0, 1);
  const angle = (p * Math.PI) / 2;
  return { outGain: Math.cos(angle), inGain: Math.sin(angle) };
}

/** Precomputed equal-power gain curves as Float32Arrays for AudioParam.setValueCurveAtTime. */
export function equalPowerCurves(steps = 64): { outCurve: Float32Array; inCurve: Float32Array } {
  const outCurve = new Float32Array(steps);
  const inCurve = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const { outGain, inGain } = equalPowerGains(i / (steps - 1));
    outCurve[i] = outGain;
    inCurve[i] = inGain;
  }
  return { outCurve, inCurve };
}

/** The most bars two songs may both be audible in an ordinary transition. */
export const MAX_OVERLAP_BARS = 2;
/** And the most seconds, whatever the tempo: at a slow tempo two bars is long. */
export const MAX_OVERLAP_SEC = 6;

/** How many seconds two songs may both be audible in an ordinary transition at this tempo: MAX_OVERLAP_BARS bars, held between MIN_CROSSFADE_SEC and MAX_OVERLAP_SEC. */
export function overlapSecFor(bpm: number): number {
  const tempo = bpm > 0 ? bpm : 120;
  return clamp((MAX_OVERLAP_BARS * 4 * 60) / tempo, MIN_CROSSFADE_SEC, MAX_OVERLAP_SEC);
}

/**
 * The volumes of a hand-over `progress` of the way through (0 to 1) in which the first song goes out faster than the second comes in: the first is under 0.2 only once the second is above 0.9, and silent at
 * the end. The second song rises as an equal-power fade does; the first follows cos^1.5, which keeps the combined loudness within about 1 dB (a plain equal-power fade leaves the first song above 0.2 for
 * about 87% of the hand-over, this one for about 76%: the shorter window does most of the work, this just stops the first song hanging on at the end).
 */
export function quickOutGains(progress: number): { outGain: number; inGain: number } {
  const p = Math.min(1, Math.max(0, progress));
  const angle = (p * Math.PI) / 2;
  return { outGain: Math.cos(angle) ** 1.5, inGain: Math.sin(angle) };
}

/** The curves of a whole transition window handed over by quickOutGains: the first song goes out faster than the second comes in, from the first point to the last. */
export function quickOutCurves(steps = 64): { outCurve: Float32Array; inCurve: Float32Array } {
  const outCurve = new Float32Array(steps);
  const inCurve = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const { outGain, inGain } = quickOutGains(i / (steps - 1));
    outCurve[i] = outGain;
    inCurve[i] = inGain;
  }
  return { outCurve, inCurve };
}

/**
 * The categories whose window is a plain two-song overlap, so the window itself is held to overlapSecFor (two bars, 3 to 6 s): the first song fades out and the second in over it, and the effect and the
 * incoming entry are scheduled from that window, so both stay where they are meant to be (the second song is heard from its planned entry; an EQ or filter move happens while both songs play). The others
 * keep the window their technique defines: a riser, a drop swap, a tempo ramp or a reverse are long on purpose, a brake, a spin-up, a scratch or a cut are short already, and vocal layering needs its length
 * (the acapella is laid over the other song for the whole window, so a 4 s window would leave it nothing to do).
 */
export const QUICK_OUT_CATEGORIES: ReadonlySet<TransitionCategory> = new Set<TransitionCategory>(["blend", "eq-filter", "eq-kill", "reverb", "effects", "digital"]);

// bestTempoRatio lives in tempoRatio.ts (a leaf the analysis worker can import); re-exported so callers are unchanged.
export { bestTempoRatio };

/**
 * Whether a real, independent-time-stretch tempo ramp is worth attempting
 * for this pair: both tempo readings need to be genuinely trustworthy (a
 * ramp toward a fabricated BPM is worse than not ramping at all — same
 * reasoning as MIN_TEMPO_CONFIDENCE_FOR_TRUST elsewhere), and the gap has
 * to sit within TEMPO_RAMP_MAX_BPM_DELTA. Below TEMPO_SYNC_MAX_DELTA a plain
 * tempoSync blend already handles it with no ramp needed; this only governs
 * whether it's worth reaching for the ramp at all.
 */
export function isTempoRampEligible(currentAnalysis: TrackAnalysis, nextAnalysis: TrackAnalysis): boolean {
  if (
    currentAnalysis.bpmConfidence < MIN_TEMPO_CONFIDENCE_FOR_TRUST ||
    nextAnalysis.bpmConfidence < MIN_TEMPO_CONFIDENCE_FOR_TRUST
  ) {
    return false;
  }
  const bpmDelta = Math.abs(bestTempoRatio(currentAnalysis.bpm, nextAnalysis.bpm) - 1);
  return bpmDelta <= TEMPO_RAMP_MAX_BPM_DELTA;
}

function windowBeatsForTransition(t: TransitionEntry, tempoSync: boolean, bpmDelta: number): number {
  switch (t.category) {
    case "cut":
      // A real hard cut is near-instant; MIN_WINDOW_SEC_BY_CATEGORY (not
      // MIN_CROSSFADE_SEC) is what actually floors this in seconds.
      return t.id === "hard-cut" ? 0.25 : 1;
    case "scratch":
      // Transform Chop is a faster, more clipped toggle than a beat juggle.
      return t.id === "transform-chop" ? 2 : 4;
    case "brake":
      return 4;
    case "spin-up":
      return 4;
    case "riser":
      return 16;
    case "blend":
      return tempoSync && bpmDelta < 0.03 ? 32 : 16;
    case "eq-filter":
      return tempoSync ? 16 : 8;
    case "eq-kill":
      return 8;
    case "reverb":
      return 12;
    case "drop":
      return 16;
    case "tempo-ramp":
      // Deliberately long — the whole point is a gradual, extended shift.
      return 64;
    case "tag-sample":
      return 2;
    case "word-play":
      return 2;
    case "effects":
      return 8;
    case "digital":
      return 16;
    case "beat-repeat":
      // 8 beats, chosen to exactly match BEAT_REPEAT_BARS * 4 *
      // BEAT_REPEAT_REPEATS in DualDeckStage.tsx (0.25 * 4 * 8), so the
      // stutter always fills its window regardless of tempo.
      return 8;
    case "vocal":
      // Doubled vs. the 8-beat default — a layered vocal needs enough
      // runway to actually register as a musical gesture, not a blip.
      return 16;
    case "reverse":
      // A short, punchy rewind gesture — real reversed audio for the
      // outgoing track's own last few bars, not a long, gradual effect.
      return 8;
    case "loop":
      // Long enough for the real, indefinite loop to actually repeat a few
      // times (not just once) while the incoming track's intro plays.
      return 16;
    default:
      return 8;
  }
}

/**
 * Per-category floor for the transition window, in seconds — a flat
 * MIN_CROSSFADE_SEC applied to every category would force even a "hard cut"
 * or scratch-style stutter into at least a multi-second crossfade, which is
 * exactly why cuts and chops used to sound like generic fades.
 */
const MIN_WINDOW_SEC_BY_CATEGORY: Record<TransitionCategory, number> = {
  cut: 0.15,
  scratch: 0.6,
  brake: 1.5,
  "spin-up": 1.5,
  riser: 4,
  blend: MIN_CROSSFADE_SEC,
  "eq-filter": MIN_CROSSFADE_SEC,
  "eq-kill": MIN_CROSSFADE_SEC,
  reverb: MIN_CROSSFADE_SEC,
  drop: MIN_CROSSFADE_SEC,
  "tempo-ramp": 8,
  "tag-sample": 1.5,
  "word-play": 1.5,
  effects: MIN_CROSSFADE_SEC,
  digital: MIN_CROSSFADE_SEC,
  vocal: MIN_CROSSFADE_SEC,
  "beat-repeat": 2,
  reverse: 2,
  loop: 4,
};

export type TransitionEffect =
  | "none"
  | "highpass-sweep"
  | "lowpass-sweep"
  | "echo-tail"
  | "brake"
  | "spin-up"
  | "riser"
  | "stutter-gate"
  | "scratch-chirp"
  | "eq-kill"
  | "reverb-wash"
  | "tag-sample"
  | "word-play"
  | "loop-roll"
  | "channel-eq-work"
  | "vocal-layer"
  | "reverse-out"
  | "loop-hold";

const TRANSITION_EFFECT_BY_ID: Record<string, TransitionEffect> = {
  "bass-swap": "highpass-sweep",
  "filter-sweep": "lowpass-sweep",
  "echo-out": "echo-tail",
  spinback: "brake",
  "spin-up": "spin-up",
  "riser-uplift": "riser",
  "scratch-transition": "scratch-chirp",
  "beat-juggle-transition": "stutter-gate",
  "transform-chop": "scratch-chirp",
  "eq-kill-mix": "eq-kill",
  "reverb-wash": "reverb-wash",
  "tag-drop": "tag-sample",
  "word-play-drop": "word-play",
  "beat-repeat-transition": "loop-roll",
  "three-band-sweep": "channel-eq-work",
  "vocal-layering": "vocal-layer",
  "reverse-tail": "reverse-out",
  "loop-hold-transition": "loop-hold",
};

/**
 * Gain shape for a "brake"/spinback transition: the outgoing track holds at
 * full volume while it's audibly slowing down (all the character is in the
 * pitch ramp, driven separately by playbackRate), then both decks
 * equal-power crossfade in the final stretch as the incoming track drops
 * in at full tempo.
 */
export function brakeGainCurves(
  steps = 64,
  dropStartRatio = 0.75
): { outCurve: Float32Array; inCurve: Float32Array } {
  const outCurve = new Float32Array(steps);
  const inCurve = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const p = i / (steps - 1);
    if (p < dropStartRatio) {
      outCurve[i] = 1;
      inCurve[i] = 0;
    } else {
      const dropProgress = (p - dropStartRatio) / (1 - dropStartRatio);
      const { outGain, inGain } = equalPowerGains(dropProgress);
      outCurve[i] = outGain;
      inCurve[i] = inGain;
    }
  }
  return { outCurve, inCurve };
}

/**
 * Gain shape for a "spin up" transition — the mirror of a brake: the
 * outgoing track drops out quickly at the start while the incoming track
 * comes up early and holds, so its playbackRate ramp (driven separately,
 * from slow up to full speed) is clearly audible the whole time rather
 * than being masked by a still-present outgoing track.
 */
export function spinUpGainCurves(
  steps = 64,
  riseEndRatio = 0.25
): { outCurve: Float32Array; inCurve: Float32Array } {
  const outCurve = new Float32Array(steps);
  const inCurve = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const p = i / (steps - 1);
    if (p < riseEndRatio) {
      const riseProgress = p / riseEndRatio;
      const { outGain, inGain } = equalPowerGains(riseProgress);
      outCurve[i] = outGain;
      inCurve[i] = inGain;
    } else {
      outCurve[i] = 0;
      inCurve[i] = 1;
    }
  }
  return { outCurve, inCurve };
}

/**
 * Alternating hard on/off gain gate for scratch/beat-juggle-style
 * transitions — toggles between the outgoing and incoming deck, always
 * landing on the incoming deck for the final segment.
 */
export function stutterGateCurves(
  steps = 64,
  toggleCount = 8
): { outCurve: Float32Array; inCurve: Float32Array } {
  const outCurve = new Float32Array(steps);
  const inCurve = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const p = i / (steps - 1);
    const toggleIndex = Math.min(toggleCount - 1, Math.floor(p * toggleCount));
    const incomingIsUp = toggleIndex % 2 === 1 || toggleIndex === toggleCount - 1;
    outCurve[i] = incomingIsUp ? 0 : 1;
    inCurve[i] = incomingIsUp ? 1 : 0;
  }
  return { outCurve, inCurve };
}

/**
 * Gain shape for a matched mashup's full overlap window: both decks ease
 * to a shared mid-level (so the combined loudness of two full mixes
 * playing together doesn't spike), hold there for the bulk of the
 * section, then resolve down to a normal single-track handoff using the
 * same equal-power taper every other blend uses — "no sudden stop"
 * applies here exactly as everywhere else, just stretched across bars
 * instead of seconds.
 */
export function mashupGainCurves(
  steps = 128,
  holdStartRatio = 0.15,
  holdEndRatio = 0.7,
  midLevel = 0.75
): { outCurve: Float32Array; inCurve: Float32Array } {
  const outCurve = new Float32Array(steps);
  const inCurve = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const p = i / (steps - 1);
    if (p < holdStartRatio) {
      const local = p / holdStartRatio;
      outCurve[i] = 1 - local * (1 - midLevel);
      inCurve[i] = local * midLevel;
    } else if (p < holdEndRatio) {
      outCurve[i] = midLevel;
      inCurve[i] = midLevel;
    } else {
      const local = (p - holdEndRatio) / (1 - holdEndRatio);
      const { outGain, inGain } = equalPowerGains(local);
      outCurve[i] = midLevel * outGain;
      inCurve[i] = midLevel + (1 - midLevel) * inGain;
    }
  }
  return { outCurve, inCurve };
}

// ---------------------------------------------------------------------------
// Harmonic mixing — Camelot wheel key-compatibility scoring. This is a
// selection *input* (which transition/pairing reads as musically sound),
// not a distinct audible technique, so it feeds transition scoring rather
// than becoming its own TransitionEntry.
// ---------------------------------------------------------------------------

// camelotCompatibility and the key-confidence bar live in lib/camelot.ts (so the playlist curator can use them without this whole module); re-exported here for the code that imports them from here.
export { camelotCompatibility, MIN_KEY_CONFIDENCE_FOR_SCORING };

// ---------------------------------------------------------------------------
// DJ Set Modes — a vibe/context preset that biases which transition
// *techniques* get chosen. There's no song-selection engine here (that
// would need real metadata this app doesn't have — genre tags, popularity,
// crowd sensing), so modes work on the one lever this engine actually
// controls: steering Wedding/Chill away from flashy, risky effects and
// toward clean blends, while Party/Open-Format lean into bigger, bolder
// moments. Soft score bonuses/penalties, not hard exclusions — per the
// "AI is an assistant, never the boss" principle, a mode should make a
// technique unlikely, not impossible, if it's truly the only thing that fits.
// ---------------------------------------------------------------------------

export type DjSetMode = "auto" | "club" | "wedding" | "party" | "chill" | "open-format";

const MODE_CATEGORY_BIAS: Record<DjSetMode, Partial<Record<TransitionCategory, number>>> = {
  auto: {},
  club: {
    blend: 4,
    "eq-filter": 4,
    "eq-kill": 3,
    digital: 3,
    "beat-repeat": 2,
    scratch: -4,
    brake: -3,
    "spin-up": -3,
    riser: -2,
  },
  wedding: {
    blend: 6,
    digital: 6,
    cut: 2,
    "eq-filter": 2,
    scratch: -10,
    "tag-sample": -10,
    "word-play": -10,
    "beat-repeat": -10,
    riser: -8,
    brake: -8,
    "spin-up": -8,
    reverb: -6,
    drop: -6,
  },
  party: {
    "tag-sample": 6,
    "word-play": 6,
    riser: 5,
    "beat-repeat": 5,
    drop: 4,
    "spin-up": 3,
    effects: 3,
    digital: 2,
  },
  chill: {
    blend: 6,
    reverb: 4,
    "eq-filter": 3,
    "tempo-ramp": 2,
    brake: -6,
    "spin-up": -6,
    scratch: -10,
    "tag-sample": -10,
    "word-play": -10,
    "beat-repeat": -10,
    riser: -8,
    drop: -6,
  },
  "open-format": {
    "tempo-ramp": 6,
    brake: 4,
    "spin-up": 4,
    cut: 3,
    drop: 2,
    "word-play": 2,
  },
};

/**
 * Score for how well a transition's BPM tolerance fits the actual gap.
 * Within tolerance is a flat +10 regardless of technique (a hard cut
 * doesn't care if it's 1% or 40% off). Outside tolerance, the penalty
 * scales with how far over — a technique built around tight tempo-sync
 * (a blend, an EQ mix) should score sharply worse the more mismatched the
 * pair actually is, instead of a flat -5 that genre/persona bonuses can
 * easily paper over regardless of how badly the tempos actually clash.
 *
 * `varietyBias` softens this penalty (higher floor, gentler slope) — the
 * default penalty is correct (it's what stops badly-mismatched tracks from
 * getting blended), but it also means tempo-insensitive categories like
 * "cut" win by default whenever tempo is uncertain, which real, varied-tempo
 * libraries hit constantly. Variety bias trades some of that safety for
 * more willingness to take a chance on a bolder technique.
 */
function bpmFitScore(bpmDelta: number, idealBpmDeltaMax: number, varietyBias = false): number {
  if (bpmDelta <= idealBpmDeltaMax) return 10;
  if (!Number.isFinite(idealBpmDeltaMax)) return 10;
  const excessRatio = (bpmDelta - idealBpmDeltaMax) / Math.max(idealBpmDeltaMax, 0.01);
  const slope = varietyBias ? 8 : 15;
  const floor = varietyBias ? -15 : -25;
  return Math.max(floor, -5 - excessRatio * slope);
}

/** How much the anti-repetition penalty scales under variety bias — pushes harder against repeating the same pick. */
const REPETITION_PENALTY = 7;
const REPETITION_PENALTY_VARIETY = 14;
/** Flat penalty applied to the "cut" category under variety bias — the thing that otherwise wins by default whenever tempo is uncertain. */
const VARIETY_CUT_PENALTY = 6;

export interface TransitionContext {
  bpmDelta: number;
  tempoSync: boolean;
  genreHint: string | null;
  personaDjNames: string[];
  camelotScore?: number; // 0-2, from camelotCompatibility() — omit/0 when key confidence is too low to trust
  djMode?: DjSetMode;
  /** transitionIds used for the last few transitions, most recent last — discourages picking the exact same technique over and over when several score similarly. */
  recentTransitionIds?: string[];
  /** Pins the pick to this exact transition id (must be executable), bypassing scoring entirely — a manual override for the upcoming mix. */
  forceTransitionId?: string | null;
  /** Candidates to skip this round (treated as unpickable) — used by "reroll" to cycle to the next-best alternative instead of the top score. */
  excludeTransitionIds?: string[];
  /** Trades some tempo-mismatch safety for more willingness to pick a bold technique, and pushes harder against repeating the last few picks. */
  varietyBias?: boolean;
  /** Per-category score adjustment learned from the user's own manual picks/rerolls over time (see lib/dj-weights.ts) — same shape and role as MODE_CATEGORY_BIAS, just tuned by behavior instead of a fixed preset. */
  categoryWeights?: Partial<Record<TransitionCategory, number>>;
  /** Whether both decks have a real Hot Cue drop placed (auto or manual) — the only thing that makes "drop-swap" a selectable candidate at all. Computed by planTransition from the actual tracks; never set by hand. */
  cueDropSwapEligible?: boolean;
  /** The incoming track's isolated vocal stem has been separated and is ready — gives "vocal-layering" a bonus so the stems the audio engineer got made actually get used. */
  vocalStemReady?: boolean;
}

/**
 * How far apart two tracks' tempos can be (after best-octave adjustment)
 * before a tempo-ramp stops sounding like a natural glide — the same 20%
 * ceiling mashup-engine.ts's MASHUP_MAX_TEMPO_DELTA already established as
 * where SoundTouchJS's WSOLA artifacts get noticeable, reused rather than
 * inventing a second threshold. If anything a solo pre-transition ramp
 * exposes those artifacts *more* than a mashup does (there's no second
 * layer of audio masking them), so this is already the generous end, not
 * the conservative one. Beyond this, scoring excludes the category outright
 * and a mismatched pair falls back to whatever wins among the other
 * (filter/EQ-driven) categories instead.
 */
export const TEMPO_RAMP_MAX_BPM_DELTA = 0.2;

/**
 * The same additive terms scoreTransition always computed, just kept
 * separate instead of folded straight into one number — this is what lets
 * the "why" UI (the mascot) say which factor actually won a pick instead of only
 * knowing the final score. Nothing about the scoring itself changes: `total`
 * is still the exact sum every candidate is compared on.
 */
export interface ScoreBreakdown {
  bpmFit: number;
  genreMatch: number;
  personaMatch: number;
  harmonicMatch: number;
  modeBias: number;
  learnedWeight: number;
  repetitionPenalty: number;
  /** Bonus for "drop-swap" specifically, only when both decks actually have a real Hot Cue drop placed — see cueDropSwapEligible. Zero for every other transition. */
  cueBonus: number;
  /** Bonus for "vocal-layering" specifically, only when the incoming track's vocal stem is ready — see vocalStemReady. Zero for every other transition. */
  stemBonus: number;
  total: number;
}

const EXCLUDED_BREAKDOWN: ScoreBreakdown = {
  bpmFit: 0,
  genreMatch: 0,
  personaMatch: 0,
  harmonicMatch: 0,
  modeBias: 0,
  learnedWeight: 0,
  repetitionPenalty: 0,
  cueBonus: 0,
  stemBonus: 0,
  total: -Infinity,
};

/** How much "drop-swap" outscores its unconfirmed twin "double-drop" when both decks have a real Hot Cue drop placed — comparable to personaMatch's flat bonus, enough to reliably win the tie without overriding a strong genre/mode/learned preference for something else entirely. */
const CUE_DROP_SWAP_BONUS = 8;
/** How much "vocal-layering" gains when the incoming track's vocal stem is ready — enough to win a close call (like the persona bonus), not enough to override a strong genre, mode or learned preference for something else. */
const STEM_LAYER_BONUS = 8;

function scoreTransition(t: TransitionEntry, ctx: TransitionContext): ScoreBreakdown {
  if (!t.executable) return EXCLUDED_BREAKDOWN;
  if (ctx.excludeTransitionIds?.includes(t.id)) return EXCLUDED_BREAKDOWN;
  if (t.category === "tempo-ramp" && ctx.bpmDelta > TEMPO_RAMP_MAX_BPM_DELTA) return EXCLUDED_BREAKDOWN;
  // Drop Swap is never a blind guess — it only exists as a candidate at all
  // once both decks actually have a confirmed Hot Cue drop (auto-detected
  // or hand-placed). Never fabricated, never forced: this is a scoring
  // eligibility gate, not a hard override of genre/mode/learned preference.
  if (t.id === "drop-swap" && !ctx.cueDropSwapEligible) return EXCLUDED_BREAKDOWN;

  const bpmFit = bpmFitScore(ctx.bpmDelta, t.idealBpmDeltaMax, ctx.varietyBias);
  let genreMatch = 0;
  if (ctx.genreHint) {
    if (t.idealGenres.includes(ctx.genreHint)) genreMatch += 6;
    else if (t.idealGenres.length > 0) genreMatch -= 2;
  }
  if (t.idealGenres.length === 0) genreMatch += 1;
  const personaMatch = ctx.personaDjNames.some((name) => t.exampleDjs.includes(name)) ? 8 : 0;
  const harmonicMatch = (ctx.camelotScore ?? 0) * 3;
  const modeBias = MODE_CATEGORY_BIAS[ctx.djMode ?? "auto"][t.category] ?? 0;
  const learnedWeight = ctx.categoryWeights?.[t.category] ?? 0;
  const cueBonus = t.id === "drop-swap" && ctx.cueDropSwapEligible ? CUE_DROP_SWAP_BONUS : 0;
  const stemBonus = t.id === "vocal-layering" && ctx.vocalStemReady ? STEM_LAYER_BONUS : 0;
  let repetitionPenalty = 0;
  if (ctx.varietyBias && t.category === "cut") repetitionPenalty -= VARIETY_CUT_PENALTY;
  if (ctx.recentTransitionIds?.includes(t.id)) {
    repetitionPenalty -= ctx.varietyBias ? REPETITION_PENALTY_VARIETY : REPETITION_PENALTY;
  }
  const total =
    bpmFit + genreMatch + personaMatch + harmonicMatch + modeBias + learnedWeight + cueBonus + stemBonus + repetitionPenalty;
  return { bpmFit, genreMatch, personaMatch, harmonicMatch, modeBias, learnedWeight, cueBonus, stemBonus, repetitionPenalty, total };
}

function bestScoringTransition(ctx: TransitionContext): { entry: TransitionEntry; breakdown: ScoreBreakdown } {
  let best = transitions[0];
  let bestBreakdown = EXCLUDED_BREAKDOWN;
  for (const t of transitions) {
    const breakdown = scoreTransition(t, ctx);
    if (breakdown.total > bestBreakdown.total) {
      bestBreakdown = breakdown;
      best = t;
    }
  }
  return { entry: best, breakdown: bestBreakdown };
}

export function chooseTransition(ctx: TransitionContext): TransitionEntry {
  return chooseTransitionWithBreakdown(ctx).entry;
}

/**
 * Same pick as chooseTransition, but also hands back the winning
 * candidate's score breakdown (null when forced — a manual pick bypasses
 * scoring entirely, so there's nothing to explain) for planTransition to
 * turn into the mascot's short "why" text.
 */
export function chooseTransitionWithBreakdown(
  ctx: TransitionContext
): { entry: TransitionEntry; breakdown: ScoreBreakdown | null } {
  if (ctx.forceTransitionId) {
    const forced = transitions.find((t) => t.id === ctx.forceTransitionId && t.executable);
    if (forced) return { entry: forced, breakdown: null };
  }
  const result = bestScoringTransition(ctx);
  // Excluding candidates (reroll) can in principle exhaust every viable
  // option — fall back to unrestricted scoring rather than ever returning
  // an arbitrary/wrong pick. The loop-repeat transitions stay excluded in
  // that fallback (they glitch right before the mix); only when nothing
  // else is viable at all can they be chosen.
  if (result.breakdown.total === -Infinity && ctx.excludeTransitionIds?.length) {
    const withoutLoops = bestScoringTransition({ ...ctx, excludeTransitionIds: [...LOOP_REPEAT_TRANSITION_IDS] });
    if (withoutLoops.breakdown.total !== -Infinity) return withoutLoops;
    return bestScoringTransition({ ...ctx, excludeTransitionIds: [] });
  }
  return result;
}

export interface TransitionPlan {
  transitionId: string;
  category: TransitionCategory;
  windowSec: number;
  windowBeats: number;
  /** How the two songs' volumes cross over the window: "quick-out" for a plain overlap held to two bars (quickOutCurves), "equal-power" for everything else (equalPowerCurves, or the technique's own curves). */
  handOver: "equal-power" | "quick-out";
  incomingEntryOffsetSec: number;
  tempoSync: boolean;
  tempoRatioStart: number; // incoming deck's playbackRate at transition start (1 = no adjustment)
  effect: TransitionEffect;
  rationale: string;
  /** A terse, single-factor-led version of `rationale` for the mascot's dismissible player-side label — see buildShortWhy(). */
  shortWhy: string;
}

export interface PlanTransitionArgs {
  current: { track: Track; analysis: TrackAnalysis };
  next: { track: Track; analysis: TrackAnalysis };
  genreHint?: string | null;
  overrideSec?: number | null;
  /** True when `overrideSec` was chosen by the planner (the genre plan's fade or cut), not set by the person: the two-bar overlap cap then still applies, to the length given. A person's own Crossfade setting is never cut. */
  overrideIsPlanned?: boolean;
  /** The outgoing track's current playback position, if known — enables phase-locking the incoming track's entry point to the outgoing track's current beat position (not just its own beat grid), so the downbeats actually land together instead of just matching tempo. */
  currentElapsedSec?: number | null;
  djMode?: DjSetMode;
  /** transitionIds used for the last few transitions, most recent last — discourages repeating the exact same technique back-to-back. */
  recentTransitionIds?: string[];
  /** Pins the pick to this exact transition id for this one mix, bypassing scoring — cleared by the caller after the mix starts. */
  forceTransitionId?: string | null;
  /** transitionIds to skip this round — used by "reroll" to cycle to the next-best alternative. */
  excludeTransitionIds?: string[];
  /** Trades some tempo-mismatch safety for more willingness to pick a bold technique — see bpmFitScore(). */
  varietyBias?: boolean;
  /** Per-category score adjustment learned from the user's own manual picks/rerolls over time — see lib/dj-weights.ts. */
  categoryWeights?: Partial<Record<TransitionCategory, number>>;
  /** Whether the incoming track's entry point (and the outgoing-phase-lock nudge) snaps to the beat grid. Defaults true — this is a real, user-visible toggle (DJ Decks panel), not always-on internal behavior. */
  quantize?: boolean;
  /** The incoming track's isolated vocal stem is ready (store.stemAvailability) — makes "vocal-layering" more attractive. */
  vocalStemReady?: boolean;
  /** forceTransitionId was set by the genre-aware planner (lib/genrePlanApply.ts), not by the person: the pick is explained as chosen for the genres, never as "your pick". */
  chosenByGenre?: boolean;
}

/** How many of the most recent transition ids are remembered to discourage repeating a technique back-to-back. */
export const RECENT_TRANSITIONS_KEPT = 3;

/**
 * The player state a transition plan depends on: the store's fields, by name. The DJ board preview, the sync
 * readout, the AI FX briefing and DualDeckStage's own planning all build their planTransition arguments from this
 * one shape (plus the learned category weights, which live in a separate store and are passed alongside), so they
 * can't drift apart: an input added here reaches every planner at once.
 */
export interface PlanningState {
  styleGenreHint: string | null;
  crossfadeOverrideSec: number | null;
  djMode: DjSetMode;
  forcedTransitionId: string | null;
  rerolledTransitionIds: string[];
  stemAvailability: Record<string, string | null>;
  djVarietyBias: boolean;
  quantizeEnabled: boolean;
  recentTransitionIds: string[];
  /** The genre-aware plan for the upcoming pair (lib/transitionPlanner.ts), when GENRE_TRANSITIONS_ENABLED is on and the DJ has made one. Optional: absent means the plan is exactly what it was before. */
  genrePlan?: PairGenrePlan | null;
  /** The instrumental bridge in progress (lib/instrumentalTwin.ts). While its instrumental plays, its exit starts at once, so no Tempo Ramp is picked for it (one the person pinned still is). Optional: absent means no bridge. */
  twinBridge?: { twinId: string } | null;
}

/** Transition ids whose effect is an overlay SOUND (a riser, scratch chirps, a tag stab, spoken or random words) rather than a way of moving between the two tracks: none of them is planned while TRANSITION_FX_ENABLED is off. */
export const FX_SOUND_TRANSITION_IDS: readonly string[] = Object.entries(TRANSITION_EFFECT_BY_ID)
  .filter(([, effect]) => effect === "riser" || effect === "scratch-chirp" || effect === "tag-sample" || effect === "word-play")
  .map(([id]) => id);

/**
 * Transition ids whose effect REPEATS a piece of the outgoing song (a beat-repeat stutter, or a held loop of its last bars)
 * while the next song comes in. A listener hears that as a glitch right before the mix, so the automatic planner never picks
 * them; a transition pinned by hand still can (forceTransitionId bypasses the exclusions).
 */
export const LOOP_REPEAT_TRANSITION_IDS: readonly string[] = Object.entries(TRANSITION_EFFECT_BY_ID)
  .filter(([, effect]) => effect === "loop-roll" || effect === "loop-hold")
  .map(([id]) => id);

/** Transition ids that want the outgoing song's tempo glided toward the next one's before the blend (DualDeckStage's startTempoRamp): a mix with no time for that leaves them out. */
export const TEMPO_RAMP_TRANSITION_IDS: readonly string[] = transitions.filter((t) => t.category === "tempo-ramp").map((t) => t.id);

/**
 * planTransition's arguments for A -> B under `state`. `ignoreOverrides` drops a pinned or re-rolled pick, giving
 * "what auto-scoring alone would choose" (used to learn from the user's overrides); the stem rules still apply.
 */
export function planArgsFromState(
  state: PlanningState,
  categoryWeights: Partial<Record<TransitionCategory, number>>,
  current: PlanTransitionArgs["current"],
  next: PlanTransitionArgs["next"],
  opts: { currentElapsedSec?: number | null; ignoreOverrides?: boolean } = {}
): PlanTransitionArgs {
  const stemReady = Boolean(state.stemAvailability[next.track.id]);
  const rerolled = opts.ignoreOverrides ? [] : state.rerolledTransitionIds;
  const args: PlanTransitionArgs = {
    current,
    next,
    genreHint: state.styleGenreHint,
    overrideSec: state.crossfadeOverrideSec,
    currentElapsedSec: opts.currentElapsedSec ?? null,
    djMode: state.djMode,
    recentTransitionIds: state.recentTransitionIds,
    forceTransitionId: opts.ignoreOverrides ? null : state.forcedTransitionId,
    // vocal-layering needs the incoming track's isolated vocal, so it can't be picked without one
    excludeTransitionIds: [
      ...rerolled,
      ...(stemReady ? [] : ["vocal-layering"]),
      ...(TRANSITION_FX_ENABLED ? [] : FX_SOUND_TRANSITION_IDS),
      ...LOOP_REPEAT_TRANSITION_IDS,
      ...(state.twinBridge?.twinId === current.track.id ? TEMPO_RAMP_TRANSITION_IDS : []),
    ],
    vocalStemReady: stemReady,
    varietyBias: state.djVarietyBias,
    categoryWeights,
    quantize: state.quantizeEnabled,
  };
  // The genre layer only picks which transition to ask for, through arguments planTransition already takes; off, or no plan for this pair: the arguments are untouched.
  if (GENRE_TRANSITIONS_ENABLED && planMatchesPair(state.genrePlan, current.track.id, next.track.id)) return adjustPlanArgsForGenrePlan(args, state.genrePlan!.plan);
  return args;
}

function buildRationale(
  t: TransitionEntry,
  genreHint: string | null,
  tempoSync: boolean,
  camelotScore: number,
  hasConfidentTempo: boolean,
  wasForced: boolean,
  wasGenreChosen = false
): string {
  const harmonicNote = camelotScore >= 2 ? " Same key." : camelotScore === 1 ? " Harmonically compatible keys." : "";
  if (wasForced) {
    return `${t.name} — your pick. ${t.description}` + harmonicNote;
  }
  if (wasGenreChosen) {
    return `${t.name} — chosen for this pair of genres. ${t.description}` + harmonicNote;
  }
  const genre = genreHint ? genreFamilies.find((g) => g.id === genreHint) : null;
  const djNames = (genre?.exampleDjs.length ? genre.exampleDjs : t.exampleDjs).slice(0, 2).join(" & ");
  const tempoNote = tempoSync ? "tempo-synced" : hasConfidentTempo ? "beat-aligned" : "tempo unclear, played safe";
  const base = djNames
    ? `${t.name}, ${genreHint ? `channeling ${djNames}'s ${genre?.name ?? ""} energy` : `in the style of ${djNames}`} — ${tempoNote}. ${t.description}`
    : `${t.name} — ${tempoNote}. ${t.description}`;
  return base + harmonicNote;
}

/**
 * Below this, a learned-weight nudge isn't confidently "your usual pick"
 * yet — dj-weights.ts's LEARNING_NUDGE_UP is +2 per override, so this
 * requires roughly two-plus consistent overrides before the mascot credits
 * learned preference as the deciding factor rather than one lucky nudge.
 */
const LEARNED_WEIGHT_CALLOUT_THRESHOLD = 4;

/** Short "for {context}" clause for the "leaning into your usual pick" phrasing — same DjSetMode set as MODE_CATEGORY_BIAS, phrased for a sentence rather than a UI label. */
const MODE_WHY_CONTEXT: Record<DjSetMode, string> = {
  auto: "moments like this",
  club: "club sets",
  wedding: "wedding sets",
  party: "high-energy moments",
  chill: "chill sets",
  "open-format": "genre-bridging moments",
};

/**
 * A terse, single-sentence version of buildRationale's narrative, for a
 * small dismissible label near the player rather than the full DeckView
 * panel. Picks whichever factor(s) actually decided this pick instead of
 * narrating every input every time — genuinely driven by the winning
 * breakdown, not a canned rotation of phrases.
 */
function buildShortWhy(
  t: TransitionEntry,
  genreHint: string | null,
  personaDjNames: string[],
  djMode: DjSetMode,
  tempoSync: boolean,
  camelotScore: number,
  breakdown: ScoreBreakdown | null,
  wasForced: boolean,
  wasGenreChosen = false
): string {
  if (wasForced) return `${t.name} — your pick`;
  if (wasGenreChosen) return `${t.name} — fits the genres`;
  if (!breakdown) return `${t.name} — best fit available`;

  const genre = genreHint ? genreFamilies.find((g) => g.id === genreHint) : null;
  const candidateDjNames = genre?.exampleDjs.length ? genre.exampleDjs : t.exampleDjs;
  const matchedDjNames = candidateDjNames.filter((name) => personaDjNames.includes(name));

  const isTopFactor =
    breakdown.learnedWeight >= breakdown.personaMatch &&
    breakdown.learnedWeight >= breakdown.harmonicMatch &&
    breakdown.learnedWeight >= breakdown.genreMatch;
  if (breakdown.learnedWeight >= LEARNED_WEIGHT_CALLOUT_THRESHOLD && isTopFactor) {
    return `Leaning into your usual pick for ${MODE_WHY_CONTEXT[djMode]}`;
  }
  if (breakdown.cueBonus > 0) return "Landing both drops on confirmed Hot Cues";
  if (breakdown.stemBonus > 0) return "Layering the incoming vocal from its separated stems";
  if (tempoSync && camelotScore >= 1) return "Blending on tempo + key match";
  if (tempoSync) return "Blending on a tempo match";
  if (camelotScore >= 1) return "Matched on key compatibility";
  if (breakdown.personaMatch > 0 && matchedDjNames.length > 0) {
    return `Channeling ${matchedDjNames.slice(0, 2).join(" & ")}'s style`;
  }
  if (breakdown.genreMatch >= 4 && genre) return `Matching the ${genre.name} vibe`;
  return `${t.name} — best overall fit`;
}

/**
 * Plans a musically-aware transition between two tracks: picks a transition
 * style from the repertoire in data/transitions.ts (factoring in tempo,
 * genre, persona, and Camelot-wheel key compatibility), sizes the overlap
 * window in beats (not an arbitrary second count), and snaps the incoming
 * track's entry point to its own beat grid near its energy-onset — never a
 * bare 0 — or, for Double Drop / Drop Swap, to land its own drop at the
 * window's end (a confirmed Hot Cue drop when one's placed, the single
 * best-effort dropAtSec otherwise). Drop Swap itself only becomes a
 * selectable candidate when both decks have a real Hot Cue drop placed.
 */
export function planTransition({
  current,
  next,
  genreHint = null,
  overrideSec = null,
  overrideIsPlanned = false,
  currentElapsedSec = null,
  djMode = "auto",
  recentTransitionIds = [],
  forceTransitionId = null,
  excludeTransitionIds = [],
  varietyBias = false,
  categoryWeights = {},
  quantize = true,
  vocalStemReady = false,
  chosenByGenre = false,
}: PlanTransitionArgs): TransitionPlan {
  const bpmDelta = Math.abs(bestTempoRatio(current.analysis.bpm, next.analysis.bpm) - 1);
  // Two tracks that both fell back to the same neutral 120 BPM (low
  // confidence, not real data) would otherwise read as a perfect
  // bpmDelta-of-0 match. Require real confidence on both sides before
  // trusting the numbers enough to call it tempo-synced or feed them to
  // scoring as-is — an inflated "we don't actually know" delta pushes
  // precision-dependent techniques (blends, EQ mixes) to score the way
  // they should when the tempo match is fabricated, not real.
  const hasConfidentTempo =
    current.analysis.bpmConfidence >= MIN_TEMPO_CONFIDENCE_FOR_TRUST &&
    next.analysis.bpmConfidence >= MIN_TEMPO_CONFIDENCE_FOR_TRUST;
  const tempoSync = hasConfidentTempo && bpmDelta <= TEMPO_SYNC_MAX_DELTA;
  const scoringBpmDelta = hasConfidentTempo ? bpmDelta : Math.max(bpmDelta, TEMPO_SYNC_MAX_DELTA + 0.05);
  const genreFamily = genreHint ? genreFamilies.find((g) => g.id === genreHint) : null;
  const personaDjNames = genreFamily?.exampleDjs ?? [];
  const camelotScore =
    current.analysis.keyConfidence >= MIN_KEY_CONFIDENCE_FOR_SCORING &&
    next.analysis.keyConfidence >= MIN_KEY_CONFIDENCE_FOR_SCORING
      ? camelotCompatibility(current.analysis.camelotKey, next.analysis.camelotKey)
      : 0;

  // Hot Cue drops (src/lib/hot-cues.ts) — Cue 4/Cue 6, auto-detected or
  // hand-placed — are a real, confirmable version of the single best-effort
  // dropAtSec below. "drop-swap" only becomes a selectable candidate when
  // both decks actually have one; the incoming track's own first available
  // drop cue (afterSec 0 always prefers Cue 4 over Cue 6 — starting a new
  // track at its *second* drop would skip its intro/first build entirely)
  // also replaces the plain dropAtSec target for whichever "drop"-category
  // transition ends up chosen, cue-aware or not.
  const currentHotCues = resolveHotCues(current.track, current.analysis);
  const nextHotCues = resolveHotCues(next.track, next.analysis);
  const nextCueDropAtSec = upcomingDropCueAtSec(nextHotCues, 0);
  const cueDropSwapEligible = upcomingDropCueAtSec(currentHotCues, 0) != null && nextCueDropAtSec != null;

  const { entry: transition, breakdown } = chooseTransitionWithBreakdown({
    bpmDelta: scoringBpmDelta,
    tempoSync,
    genreHint,
    personaDjNames,
    camelotScore,
    djMode,
    recentTransitionIds,
    forceTransitionId,
    excludeTransitionIds,
    varietyBias,
    categoryWeights,
    cueDropSwapEligible,
    vocalStemReady,
  });
  const wasPinned = Boolean(forceTransitionId) && transition.id === forceTransitionId;
  // A pin the genre planner made is not the person's own: it keeps its own wording and never counts as "your pick".
  const wasForced = wasPinned && !chosenByGenre;
  const wasGenreChosen = wasPinned && chosenByGenre;

  const windowBeats = windowBeatsForTransition(transition, tempoSync, bpmDelta);
  const effectiveBpm = current.analysis.bpm > 0 ? current.analysis.bpm : 120;
  const minWindowSec = MIN_WINDOW_SEC_BY_CATEGORY[transition.category];
  // A plain overlap is held to two bars (overlapSecFor), unless the person chose the crossfade length: their setting means what it says. A length the genre planner chose is still held to it.
  const personsOwnSec = overrideSec != null && !overrideIsPlanned;
  // A transition the person pinned by name (Long Blend) keeps the length it is named for.
  const quickOut = !personsOwnSec && !wasForced && QUICK_OUT_CATEGORIES.has(transition.category);
  const plainWindowSec =
    overrideSec != null
      ? clamp(overrideSec, MIN_CROSSFADE_SEC, MAX_CROSSFADE_SEC)
      : clamp((windowBeats * 60) / effectiveBpm, minWindowSec, MAX_CROSSFADE_SEC);
  const windowSec = quickOut ? Math.max(minWindowSec, Math.min(plainWindowSec, overlapSecFor(effectiveBpm))) : plainWindowSec;

  // A Tempo Ramp deliberately bridges a wider gap than normal tempoSync
  // allows, gradually, across its unusually long window — everything else
  // only attempts a tempo-ratio adjustment when tracks are already close.
  // Either way, only worth attempting when the tempo readings are actually
  // trustworthy — ramping toward a fabricated ratio is worse than not
  // ramping at all.
  const attemptsTempoRatio = hasConfidentTempo && (tempoSync || transition.category === "tempo-ramp");
  const tempoRatioStart = attemptsTempoRatio
    ? bestTempoRatio(current.analysis.bpm, next.analysis.bpm)
    : 1;

  // Double Drop / Drop Swap: target the incoming track's own drop to land
  // right at the end of the window, instead of just its post-intro energy
  // onset — the whole point of either technique is the two drops
  // coinciding. Prefers the confirmed Hot Cue drop (nextCueDropAtSec,
  // computed above) over the single best-effort dropAtSec whenever one's
  // actually placed — same target either way whichever "drop"-category
  // entry scoring picked, cue-aware or not.
  // When there's no real drop detection at all (no waveform data — e.g. a
  // YouTube track, see structural-estimate.ts), fall back to a structural
  // guess instead of leaving a "drop"-category transition targeting
  // nothing (which would otherwise just land at t=0, the very start of the
  // track).
  const estimatedDropTargetSec =
    next.analysis.waveformPeaks.length === 0 && next.track.durationSec > 0
      ? estimateStructuralCues(next.track.durationSec).estimatedDropAtSec
      : null;
  const dropTargetSec = nextCueDropAtSec ?? next.analysis.dropAtSec ?? estimatedDropTargetSec;
  const rawEntryOffsetSec =
    transition.category === "drop" && dropTargetSec != null
      ? Math.max(0, dropTargetSec - windowSec)
      : next.analysis.energyOnsetSec;
  const baseEntryOffsetSec = quantize
    ? snapToBeatGrid(rawEntryOffsetSec, next.analysis.beatGridOffsetSec, next.analysis.bpm)
    : rawEntryOffsetSec;
  const latestSensibleEntrySec = Math.max(0, next.track.durationSec - MIN_CROSSFADE_SEC);

  // Bar/phrase matching: when BOTH tracks have a trustworthy song map
  // (src/lib/song-map.ts), start the incoming track on one of its bar lines
  // — or an 8-bar phrase boundary — shifted so both tracks are on the same
  // beat of the bar when the mix begins. This replaces the beat-level
  // phase-lock below, which only guarantees the beats line up, not which
  // beat of the bar. Drop transitions stay on the nearest bar line rather
  // than a phrase boundary a couple of bars away, since they have to land
  // the incoming drop at the end of the window. Anything the maps can't
  // answer falls through to the beat-grid logic unchanged.
  // Only when each map's tempo agrees with that track's analysed tempo (which drives tempo sync and playback rate).
  const barAlignedEntrySec =
    quantize &&
    songMapMatchesBpm(next.analysis.songMap, next.analysis.bpm) &&
    songMapMatchesBpm(current.analysis.songMap, current.analysis.bpm)
    ? alignEntryToBar(next.analysis.songMap, rawEntryOffsetSec, current.analysis.songMap, currentElapsedSec, {
        preferPhrase: transition.category !== "drop",
      })
    : null;
  let entryOffsetSec = barAlignedEntrySec ?? baseEntryOffsetSec;
  // Fallback phase-lock (no usable song maps): snapping to the incoming track's own beat grid gets the
  // tempo right, but says nothing about where the outgoing track currently
  // sits within ITS beat cycle — so the two downbeats can still land apart
  // even though both tracks are on-tempo. Nudge the entry point forward by
  // the outgoing track's current sub-beat phase (converted into incoming-
  // track-time via the rate the incoming deck starts at) so the two
  // downbeats actually coincide the moment the incoming track starts.
  if (barAlignedEntrySec == null && quantize && currentElapsedSec != null && current.analysis.bpm > 0) {
    const fromBeatLenSec = 60 / current.analysis.bpm;
    const fromPhaseSec =
      (((currentElapsedSec - current.analysis.beatGridOffsetSec) % fromBeatLenSec) + fromBeatLenSec) %
      fromBeatLenSec;
    entryOffsetSec += fromPhaseSec * tempoRatioStart;
  }
  const incomingEntryOffsetSec = clamp(entryOffsetSec, 0, latestSensibleEntrySec);

  return {
    transitionId: transition.id,
    category: transition.category,
    windowSec,
    windowBeats: quickOut ? (windowSec * effectiveBpm) / 60 : windowBeats,
    handOver: quickOut ? "quick-out" : "equal-power",
    incomingEntryOffsetSec,
    tempoSync,
    tempoRatioStart,
    effect: TRANSITION_EFFECT_BY_ID[transition.id] ?? "none",
    rationale: buildRationale(transition, genreHint, tempoSync, camelotScore, hasConfidentTempo, wasForced, wasGenreChosen),
    shortWhy: buildShortWhy(transition, genreHint, personaDjNames, djMode, tempoSync, camelotScore, breakdown, wasForced, wasGenreChosen),
  };
}

/** Simple flat-timer fade, used only for the Auto-DJ-off tail fade and as a last resort if audio decoding itself fails. */
export function planSimpleFade(windowSec = AUTO_DJ_OFF_FADE_SEC): TransitionPlan {
  return {
    transitionId: "hard-cut",
    category: "cut",
    windowSec: clamp(windowSec, 1, MAX_CROSSFADE_SEC),
    windowBeats: 0,
    handOver: "equal-power",
    incomingEntryOffsetSec: 0,
    tempoSync: false,
    tempoRatioStart: 1,
    effect: "none",
    rationale: "Simple fade (Auto-DJ off, or analysis unavailable).",
    shortWhy: "Simple fade",
  };
}
