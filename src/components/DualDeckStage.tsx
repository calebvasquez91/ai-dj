"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import {
  AUTO_DJ_OFF_FADE_SEC,
  MAX_ACTIVE_PLAY_SEC,
  MIN_ACTIVE_PLAY_SEC,
  TRACK_FADE_IN_SEC,
  TRACK_FADE_OUT_SEC,
  bestTempoRatio,
  brakeGainCurves,
  MAX_OVERLAP_SEC,
  equalPowerCurves,
  quickOutCurves,
  isTempoRampEligible,
  MIN_TEMPO_CONFIDENCE_FOR_TRUST,
  mashupGainCurves,
  planSimpleFade,
  planArgsFromState,
  planTransition,
  snapToBeatGrid,
  spinUpGainCurves,
  stutterGateCurves,
  type TransitionPlan,
} from "@/lib/mix-engine";
import { jumpBeats, BEAT_JUMP_COUNT } from "@/lib/beat-grid";
import { AudioBufferCache } from "@/lib/audioBufferCache";
import { analyzeTrackFromUrl, fallbackAnalysis, type TrackAnalysis } from "@/lib/audio-analysis";
import { getLyricalFingerprint } from "@/lib/lyrics";
import { cancelHypePhrase, speakHypePhrase } from "@/lib/wordPlay";
import { shouldTriggerAmbience } from "@/lib/ambience";
import { useDjWeights, LEARNING_NUDGE_UP, LEARNING_NUDGE_DOWN } from "@/lib/dj-weights";
import { planMashup, MASHUP_COOLDOWN_SEC, type MashupPlan } from "@/lib/mashup-engine";
import { reverseSamples } from "@/lib/reverse-audio";
import { resolveHotCues, upcomingDropCueAtSec } from "@/lib/hot-cues";
import { createTimeStretchVoice, preloadTimeStretch, type TimeStretchVoice } from "@/lib/time-stretch";
import { filterStateToKnobPos } from "@/lib/mixer-controls";
import { MAX_FX_VOLUME_MULTIPLIER } from "@/lib/ai-fx";
import {
  TRANSITION_LEAD_SEC,
  ambientDuckState,
  duckRampSec,
  duckRatio,
  scaledFxGain,
  type AmbientDuckState,
} from "@/lib/layerMix";
import { BoundedCache } from "@/lib/boundedCache";
import { ANALYSIS_JOB_TIMEOUT_MS, analysesStored, pickNextAnalysisJob, upgradeReplacesSaved } from "@/lib/analysisJobs";
import { LOOKUP_LOOKAHEAD, reachableTracks } from "@/lib/lookahead";
import { withTimeout } from "@/lib/withTimeout";
import { voiceCutoffSec, voiceMapFromStem } from "@/lib/voiceMap";
import { DJ_EQ_ENABLED, GENRE_TRANSITIONS_ENABLED, SCRATCH_ENABLED, STUTTER_ENABLED, SONG_SYNC_ENABLED, STEM_FEATURES_ENABLED, VOCAL_MASHUP_ENABLED } from "@/lib/featureFlags";
import { genrePlanSkipsSongSync } from "@/lib/genrePlanApply";
import { ALIGNED_MAX_HOLD_MS, incomingIsLoading, incomingIsReady, MAX_INCOMING_HOLD_MS, NATURAL_END_HOLD_LEAD_SEC, needsEntrySeek, shouldHoldForIncoming, shouldPreloadNext, type IncomingState } from "@/lib/nextTrackPreload";
import { playbackUrl } from "@/lib/instrumentalMode";
import { djHoldsBass, releaseLowCut, runDjEqTick } from "@/lib/djEq";
import { applySongMove, planSongMove, SONG_MOVE_LABELS } from "@/lib/djSongMoves";
import { useDjActivity } from "@/lib/djActivityStore";
import { bandTarget, EQ_BANDS, handoffActive, type EqBand } from "@/lib/eqBoard";
import { useEqBoard } from "@/lib/eqBoardStore";
import { manualStutter, planStutter, scheduleStutter, stutterNoteFor, STUTTER_MIN_DECK_LEVEL, type StutterMove } from "@/lib/stutter";
import { planScratchOverSong } from "@/lib/scratch";
import { playScratch } from "@/lib/scratchAudio";
import { useDjMoveLoop } from "@/components/useDjMoveLoop";
import { useDjMoves } from "@/lib/djMovesStore";
import { SETTLE_INTERRUPTION_EVENT, WAKE_AUDIO_EVENT, interruptionResumable, isStuckMuted, looksMuted, rmsLevel, shouldRestartDeck, shouldResumeContext, wakeVerdict } from "@/lib/backgroundAudio";
import { TRANSITION_FX_ENABLED, buildSyncReport } from "@/lib/syncEngine";
import {
  SONG_SYNC_CROSSFADE_BARS,
  addElementClockSample,
  addPhaseReading,
  averagedPhaseError,
  estimateElementClockOffset,
  beatsUntilMixOut,
  fitMorphToRoom,
  initialSongSyncStatus,
  morphRealSeconds,
  planSongSync,
  sectionLabelAt,
  songSyncCrossfadeCurves,
  songSyncHandOverTiming,
  songSyncStateAt,
  songSyncTrigger,
  type SongSyncPhase,
  type SongSyncPlan,
  type SongSyncStatus,
} from "@/lib/songSync";
import { overridesFromReview } from "@/lib/ai-sync";
import { requestSyncReview } from "@/lib/syncReviewClient";
import {
  instrumentalFromMixAndVocal,
  isVocalMashupPair,
  nextGridPointAfter,
  planVocalMashup,
  toMashupPlan,
  vocalMashupGainCurves,
  vocalMashupPhase,
  vocalMashupGainsAt,
  vocalMashupTempoPitchAt,
  type VocalMashupPlan,
} from "@/lib/vocalMashup";
import { INITIAL_AUTO_FX_STATE, decideAutoFx, type AutoFxState } from "@/lib/autoFx";
import { effectiveAutoFxChoice } from "@/lib/autoFxSettings";
import { FX_LOAD_IDLE, beginFxRequest, finishFxRequest, resetFxLoad, type FxLoadState } from "@/lib/fxLayer";
import { energyProfileFromPeaks } from "@/lib/energyProfile";
import { getEligibleFX, isHalloweenFx } from "@/lib/fxAffinity";
import { requestFxPlan } from "@/lib/fxPlanClient";
import { clearEngineOutput, setEngineOutput } from "@/lib/padOutput";
import { nextFxToSchedule, type PlannedFx } from "@/lib/fxScheduler";
import { songMapMatchesBpm } from "@/lib/phrase-align";
import { requestLoopPick } from "@/lib/loopApi";
import {
  SPOOKY_FX_BASE_GAIN,
  SPOOKY_FX_CACHE_MAX,
  decideSpookyFx,
  pickRandomFx,
  effectsPool,
  spookyMoment,
  type SpookyFxState,
} from "@/lib/spookyFx";
import {
  applyInsert,
  ARM_MARGIN_SEC,
  chooseInsert,
  describeInsert,
  energyBefore,
  engineerInsert,
  INSERT_STYLES,
  insertSoundsByStyle,
  hasSoundFor,
  pairInsert,
  entryFor,
  insertsAllowed,
  levelProfile,
  profileLevel,
  type LevelProfile,
  measureSound,
  NO_INSERT_MEMORY,
  pickCut,
  pickEntry,
  PREROLL_SEC,
  PREROLL_SEEK_SEC,
  prerollRate,
  rememberInsert,
  type CutPoint,
  type InsertPlan,
  type InsertStyle,
} from "@/lib/insertTransition";
import { clampFxLevel, FX_DEFAULT_LEVEL } from "@/lib/layerMix";
import type { FxSound, LocalTrack, Track } from "@/types/music";

type DeckId = "A" | "B";

/** One-shot layer (a synthesized riser/tag-sample stab, or a decoded real audio buffer like a vocal stem) that isn't part of the persistent per-deck graph. */
interface OverlayNodes {
  source: AudioBufferSourceNode;
  gain: GainNode;
  filter: BiquadFilterNode;
  /** Only populated for the vocal-layer effect — lets the meter-poll effect report its live level without adding a second read-back mechanism. */
  analyser?: AnalyserNode;
}

/** One of the two alternating Halloween ambient-background slots (layer 3) — a persistent HTMLAudioElement wired straight into the master Web Audio graph via its own GainNode, independent of both decks' own gain automation. */
interface AmbientSlot {
  el: HTMLAudioElement;
  source: MediaElementAudioSourceNode;
  gain: GainNode;
}

interface ActiveTransition {
  fromDeckId: DeckId;
  toDeckId: DeckId;
  startTime: number;
  durationMs: number;
  tempoSync: boolean;
  tempoRatioStart: number;
  effect: TransitionPlan["effect"];
  category: TransitionPlan["category"];
  tickIntervalId: ReturnType<typeof setInterval> | null;
  overlayNodes: OverlayNodes | null;
  /** The AI-matched FX sound (lib/ai-fx.ts) for this transition, if one was picked and its buffer was decoded in time — fully independent of overlayNodes above (the mix-engine's own synthesized/vocal-stem effect), since a user-uploaded FX is a separate, optional layer on top of whichever effect this transition already has. */
  fxOverlayNodes: OverlayNodes | null;
}

/**
 * A matched mashup in progress: the outgoing <audio> deck keeps playing
 * completely normally while a separate, temporary buffer-voice (decoded
 * audio run through SoundTouchJS, see lib/time-stretch.ts) plays the
 * incoming track tempo/key-matched on top for `plan.durationSec`. Not a
 * TransitionPlan — this is a much longer, differently-shaped process with
 * its own tick loop, tracked independently of `transitionRef`.
 */
interface ActiveMashup {
  fromDeckId: DeckId; // still playing normally, unprocessed
  toDeckId: DeckId; // idle <audio> deck — receives the handoff once the mashup resolves
  nextTrack: LocalTrack;
  plan: MashupPlan;
  voice: TimeStretchVoice;
  voiceGain: GainNode;
  startTime: number; // performance.now()
  durationMs: number;
  lastTickTime: number; // performance.now() at the previous tick, for integrating elapsed track-time
  /** Running estimate of the buffer-voice's position within nextTrack's own timeline — accumulates realDeltaSec * currentTempo each tick, since tempo isn't constant throughout. */
  trackTimeElapsedSec: number;
  /** The buffer-voice's tempo ratio as of the last tick (starts at plan.tempoRatio, eases to 1 during the resolve phase). */
  currentTempo: number;
  tickIntervalId: ReturnType<typeof setInterval> | null;
  /** Vocal mashup only: the incoming instrumental's voice and gain (`voice`/`voiceGain` carry the incoming vocal). */
  instVoice?: TimeStretchVoice;
  instGain?: GainNode;
  /** Vocal mashup only: the plan its gain/tempo schedule and status come from. */
  vocal?: VocalMashupPlan;
  /** Vocal mashup only: buffer-cache keys that exist just for this mashup (the incoming mix and the derived instrumental). */
  releaseKeys?: string[];
}

/**
 * A pre-transition tempo ramp in progress: the *outgoing* deck's own track
 * is temporarily played through a SoundTouchJS buffer-voice (the same
 * mechanism the mashup engine uses, just applied to the other side) so its
 * tempo can glide from 1x toward the upcoming track's native tempo — real,
 * independent time-stretching, not playbackRate — before the actual blend
 * starts. Once it reaches the target, playback hands back to the deck's own
 * <audio> element at that matched rate (an ordinary, already-accepted
 * playbackRate hold for the short blend window, same as any tempoSynced
 * incoming deck today) and the pairing is recorded in
 * tempoRampCompletedPairRef so the upcoming startTransition() call knows
 * the outgoing side already did the matching work.
 */
interface ActiveTempoRamp {
  deckId: DeckId;
  trackId: string;
  nextTrackId: string;
  voice: TimeStretchVoice;
  voiceGain: GainNode;
  /** el.currentTime at the moment the buffer-voice took over. */
  entryTrackTimeSec: number;
  /** playbackRate the deck should end up holding — makes its effective tempo match the incoming track's native tempo. */
  targetTempo: number;
  startTime: number;
  durationMs: number;
  lastTickTime: number;
  trackTimeElapsedSec: number;
  currentTempo: number;
  tickIntervalId: ReturnType<typeof setInterval> | null;
}

/** How long the pre-transition tempo ramp takes — matches tempo-ramp's own MIN_WINDOW_SEC_BY_CATEGORY floor in mix-engine.ts. */
const TEMPO_RAMP_PRE_WINDOW_SEC = 8;

// ---- Song Sync morph (lib/songSync.ts) ----
/** How often the morph's own loop runs: it reads the playing voice's position, ramps tempo/pitch, and nudges the pre-rolled incoming track into phase. */
const SONG_SYNC_TICK_MS = 50;
/** The wait for the playing track's next bar line polls its <audio> clock this often. */
const SONG_SYNC_POLL_MS = 10;
/** While a sync is being set up, the playing track's <audio> clock is read against the audio clock this often (see estimateElementClockOffset). */
const SONG_SYNC_CLOCK_SAMPLE_MS = 8;
/** The earliest bar line the morph can start on: far enough off for the swap to be set up. */
const SONG_SYNC_MIN_LEAD_SEC = 0.4;
/** While waiting for that bar line, a playhead this far outside the range it should be creeping through means the user sought, and the morph is dropped. */
const SONG_SYNC_JUMP_TOLERANCE_SEC = 0.5;
/** Overlap while the buffer-voice takes over from the deck's <audio> element (both play the same audio, so it is not heard). */
const SONG_SYNC_SWAP_FADE_SEC = 0.03;
const SONG_SYNC_SWAP_OVERLAP_MS = 120;
/** The playing track's <audio> element and the audio clock disagree about where "now" is in the song by about this much: the element's own beats reach the speakers this much before (negative) or after (positive) the audio thread's clock says they should. Added to the scheduled hand-over time so the stretcher's first sample lands on the element's own beat. Measured on the real player: a 120 BPM click track handed over untouched (the "exact" voice, sample for sample) left every later kick 3.0 and 1.75 ms early in two runs (0.04 ms spread within a run; the run-to-run difference is the audio clock being read in 2.7 ms steps), so the voice is delayed by their mean. */
const SONG_SYNC_CLOCK_OFFSET_SEC = 0.0024;
/** A morph reads the playing track this many bars past the start (the morph itself, the bars it may wait for a lock, the crossfade, and slack), then needs no more of it; the stretcher copies only that much of the track to the audio thread. */
const SONG_SYNC_VOICE_SLACK_BARS = 2;
/** The incoming track pre-rolls silently for this many bars of the playing one (at least the minimum) before the crossfade: long enough to measure its phase and nudge it into place. */
const SONG_SYNC_PREROLL_BARS = 3;
const SONG_SYNC_MIN_PREROLL_SEC = 3;
/** Phase error, seconds (averaged over the latest readings), under which the incoming track counts as lined up and over which it is moved: one limit, so nothing is both "locked" and due a nudge. Well inside the sync test's 10 ms limit; the old 20 ms never corrected a start error of 11-13 ms. */
const SONG_SYNC_PHASE_TOLERANCE_SEC = 0.005;
/** A single reading this far off is no jitter (readings scatter by about 3 ms): the incoming track is moved at once instead of waiting for the average. */
const SONG_SYNC_GROSS_PHASE_SEC = 0.02;
const SONG_SYNC_NUDGE_COOLDOWN_MS = 400;
/** Consecutive in-tolerance ticks that make the phase "locked". */
const SONG_SYNC_LOCK_STREAK = 4;
/** The incoming track enters on its first bar line at least this far into the file, so there is room to pre-roll and phase-lock it. */
const SONG_SYNC_MIN_ENTRY_SEC = 4;
/** If the phase hasn't locked when the morph arrives, the crossfade waits a bar, at most this many times, then goes anyway. */
const SONG_SYNC_MAX_LOCK_EXTENSIONS = 2;
/** The incoming deck's play() is retried this many times when the browser refuses it, then the morph stands down instead of fading into a silent deck. */
const SONG_SYNC_MAX_PLAY_FAILURES = 3;
const SONG_SYNC_DECODE_TIMEOUT_MS = 8000;
/** How long "DONE" stays on the board after the hand-over. */
const SONG_SYNC_DONE_LINGER_MS = 2500;
/** After a morph or crossfade, the Halloween loop waits this long before it comes back (the new track "fully playing"). */
const AMBIENT_RESUME_SETTLE_MS = 1500;

/**
 * A Song Sync morph in progress. The playing track's own <audio> element is swapped, on one of its bar lines, for a
 * SoundTouchJS voice (real tempo/pitch control, unlike playbackRate), whose tempo and pitch are walked, bar by bar,
 * onto the incoming track's. The incoming track pre-rolls silently on the idle deck and is nudged into phase; then a
 * two-bar volume hand-over runs and the incoming deck carries on at its own tempo and key.
 */
interface ActiveSongSync {
  fromDeckId: DeckId;
  toDeckId: DeckId;
  fromTrackId: string;
  nextTrack: LocalTrack;
  plan: SongSyncPlan;
  voice: TimeStretchVoice;
  voiceGain: GainNode;
  /** The playing track's bar line (seconds into it) the morph counts its bars from, and the length of one bar in the track's own time. */
  morphStartSrcSec: number;
  barSrcSec: number;
  /** The incoming track's bar line (seconds into it) that lands on the playing track's bar line when the crossfade starts. */
  entryB: number;
  /** The voice's current tempo ratio and pitch shift, as last applied. */
  rate: number;
  pitch: number;
  /** Smoothed wall-clock (performance.now) estimate of when the crossfade starts. Frozen once the crossfade is scheduled. */
  tXfWallMs: number | null;
  /** The incoming deck is loaded (silent, paused); it starts playing once its position would be at or past the top of the file. */
  bStarted: boolean;
  bPlaying: boolean;
  /** Times the incoming deck's play() was refused; past SONG_SYNC_MAX_PLAY_FAILURES it isn't retried. */
  bPlayFailures: number;
  lockedStreak: number;
  lastNudgeMs: number;
  /** The incoming deck's latest raw phase readings, seconds; cleared whenever it is moved. */
  phaseReadings: number[];
  extensions: number;
  crossfadeScheduled: boolean;
  crossfadeStartMs: number;
  crossfadeEndMs: number;
  status: SongSyncStatus;
  lastBar: number;
  lastStatusMs: number;
  tickIntervalId: ReturnType<typeof setInterval> | null;
}
/** A playing FX registered so the FX slider can rescale it and the "FX Playing" indicator can follow it (see trackLiveFx). */
type LiveFx = {
  gain: GainNode;
  base: number;
  audible: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  source: AudioBufferSourceNode;
  /** A Halloween sound: faded out and stopped when the active playlist stops being Spooky Music (fadeOutHalloweenFx). */
  halloween: boolean;
  /** Already being faded out by fadeOutHalloweenFx: the 500ms tick calls it again and must not restart the fade. */
  fading: boolean;
};
/** How long the FX layer's sound takes to fade out when the FX button is pressed again, or another effect replaces it. */
const FX_STOP_FADE_SEC = 0.2;
/** A planned FX that could not start within this long of its time on the audio clock (its file was still decoding) is dropped rather than played late: a riser or impact off its bar line is worse than none. */
const FX_LATE_TOLERANCE_SEC = 0.04;
/** How long Halloween sounds (the loop, a playing effect) take to fade out when the active playlist stops being Spooky Music. */
const HALLOWEEN_STOP_FADE_SEC = 1;
/** Short fade at the <audio>-element/buffer-voice swap boundary (both directions) — belt-and-suspenders against a click even though both sides play identical content from the same position. */
const TEMPO_RAMP_SWAP_FADE_SEC = 0.03;

/**
 * Reverse Playback in progress: the deck's own <audio> element is paused
 * (frozen at entryTrackTimeSec) while a one-shot AudioBufferSourceNode
 * plays the immediately-preceding windowSec of the same track, backwards,
 * through its own dedicated gain node straight into masterGain — not the
 * deck's own automated `gain` node, mirroring the mashup voice's own
 * "separate overlay, not a repurposed automation node" pattern. Ends
 * itself (source.onended) after windowSec, no tick loop needed since
 * nothing about it changes over time the way a tempo ramp's rate does.
 */
interface ActiveReverse {
  deckId: DeckId;
  entryTrackTimeSec: number;
  source: AudioBufferSourceNode;
  gain: GainNode;
}

/** Fade at the <audio>/reverse-voice swap boundary, both directions — same purpose as TEMPO_RAMP_SWAP_FADE_SEC, just a hair longer since the reverse voice's own internal fade is already handled separately (this one is only the deck's own `gain` node ducking out of the way and back). */
const REVERSE_SWAP_FADE_SEC = 0.05;
/** Manual Reverse Playback's fixed window — a few beats' worth is enough to read as an intentional "rewind" gesture. */
const MANUAL_REVERSE_WINDOW_SEC = 2;
/** The "Loop Hold" transition's fixed loop length, in bars — how much of the outgoing track's tail gets held in a real, indefinite loop (not a fixed-repeat stutter like Beat Repeat) for the whole transition window while the incoming track's intro plays underneath. */
const LOOP_HOLD_BARS = 2;

/** Per-deck nodes for the acoustic-feel + stadium-echo vocal moment — built lazily on first use, not part of the always-present per-deck graph, since it's a rarely-triggered effect. */
interface VocalEchoNodes {
  splitter: ChannelSplitterNode;
  vocalForward: GainNode;
  convolver: ConvolverNode;
  reverbGain: GainNode;
  slapDelay: DelayNode;
  slapFeedback: GainNode;
  delayGain: GainNode;
  /** Overall wet level for this effect — the only node actually automated per-trigger; everything upstream is static, silent by default. */
  sendGain: GainNode;
  /** Direct (non-reverb/delay) send for the isolated vocal-forward signal — used by the acapella-drop ad-lib to play it alone, dry, while the main mix is ducked. Silent by default. */
  dryGain: GainNode;
}

/**
 * A freeform beat-aligned loop in progress: repeats a short segment of the
 * *same* track by rewinding the active <audio> element's own currentTime —
 * not a separate buffer voice, so there's no new audio path and releasing
 * it is inherently seamless (playback just stops being rewound and
 * continues forward exactly as it already was). Used for the drum-break
 * ad-lib now; the start/bars/repeat parameters are generic enough to loop
 * any beat-aligned segment.
 */
interface ActiveLoop {
  deckId: DeckId;
  startSec: number;
  endSec: number;
  repeatsRemaining: number;
  tickIntervalId: ReturnType<typeof setInterval> | null;
}

/**
 * A real CDJ-style Loop In/Out, holding an arbitrary, user-set (or, for the
 * "loop-hold" transition, engine-set) range indefinitely until released —
 * distinct from ActiveLoop/startBeatLoop above, which is always a fixed
 * bars-count, fixed-repeat-count stutter that expires on its own. Same
 * setInterval-polls-currentTime-and-reseeks mechanism, minus the repeat
 * countdown.
 */
interface ActiveManualLoop {
  deckId: DeckId;
  startSec: number;
  endSec: number;
  tickIntervalId: ReturnType<typeof setInterval> | null;
}

/** A backspin ad-lib in progress — a plain interval driving the active deck's own playbackRate down and back up (never its gain), tracked so an external track change or seek mid-backspin can cancel it before it applies a stale rate to whatever loads next. */
interface ActiveBackspin {
  deckId: DeckId;
  intervalId: ReturnType<typeof setInterval>;
}

/** Real brakes don't slow linearly to a full stop — they decelerate hard early and crawl at the end. An ease-out curve (not linear) captures that. */
const BRAKE_MIN_RATE = 0.15;
/** How slow a "spin up" starts before ramping to full speed — the mirror of BRAKE_MIN_RATE. */
const SPIN_UP_MIN_RATE = 0.2;
/** Beat Repeat's loop-roll: how much of the outgoing track's tail gets re-triggered (a quarter-bar = one beat) and how many times — sized so BEAT_REPEAT_BARS * 4 * BEAT_REPEAT_REPEATS (8 beats) exactly matches "beat-repeat"'s windowBeats in mix-engine.ts, regardless of tempo. */
const BEAT_REPEAT_BARS = 0.25;
const BEAT_REPEAT_REPEATS = 8;
/** Manual Vinyl Brake Stop's decelerate+recover window — same fixed duration the ambience system's own "backspin" cue already uses (ambience.ts). */
const MANUAL_BACKSPIN_WINDOW_SEC = 2;

interface DeckNodes {
  source: MediaElementAudioSourceNode;
  /** Read-only tap for the mixer panel's level meter — no further output, doesn't affect the signal path. */
  meterAnalyser: AnalyserNode;
  // ---- Automation nodes, driven entirely by mix-engine.ts's transition
  // plans (plus mashups/tempo-ramps/ducking/vocal-echo elsewhere in this
  // file). The mixer panel is a read-only mirror of these — see the
  // meter-poll effect near the bottom of this file — never a second writer.
  /** Dedicated bass band for EQ Kill's stepped cuts — independent of `filter` so it never conflicts with the highpass/lowpass sweeps that node is reused for. */
  lowShelf: BiquadFilterNode;
  /** Fixed channel-EQ mid/high bands (Three-Band Sweep) — real gain-only bands, distinct from `filter`'s job as a moving-cutoff sweep control. */
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  delaySend: GainNode;
  delay: DelayNode;
  delayFeedback: GainNode;
}

const TICK_INTERVAL_MS = 100;
/** Sound-insert transitions: the earliest a cut may be planned ahead of now, how long before it the sound and both songs are read, the shortest lead for Mix Now, how close to the end an unready one is given up, and how often its performance is watched. */
const INSERT_MIN_LEAD_SEC = 12;
const INSERT_PREP_AHEAD_SEC = 45;
const INSERT_MANUAL_LEAD_SEC = 6;
/** A riser asked for by hand starts up to 8 s ahead of its cut, so it needs a later line. */
const INSERT_MANUAL_RISER_LEAD_SEC = 13;
const INSERT_LAST_CHANCE_SEC = 8;
const INSERT_TICK_MS = 40;
/** Ticks further apart than this (a background tab) are too coarse to trim the next song's speed by. */
const INSERT_STEADY_TICK_SEC = 0.2;
/** How many songs' level profiles are kept, so a mix planned again doesn't decode them again. */
const INSERT_LEVELS_KEPT = 6;

/** One sound-insert transition from planning to performance, for one pair of songs. */
interface InsertJob {
  pair: string;
  /** Asked for with Mix Now: it runs even with Auto-DJ off, on the soonest good line. */
  manual: boolean;
  /** What Mix Now does instead if this can't be played. */
  fallback: (() => void) | null;
  status: "idle" | "waiting" | "preparing" | "ready" | "performing" | "off";
  /** A cut was missed: the next one is taken on the soonest good line. */
  missed: boolean;
  cut: CutPoint | null;
  /** Where the next song will be joined, once the DJ has chosen: the idle deck is moved there ahead of time. */
  entrySec: number | null;
  ready: { plan: InsertPlan; buffer: AudioBuffer; soundId: string; style: InsertStyle; short: string; full: string } | null;
}
/** How long the vocal mashup waits for its two buffers (the vocal stem and the incoming mix) before the normal transition takes over. */
const VOCAL_MASHUP_PREP_TIMEOUT_MS = 10_000;
/** How often the vocal mashup's status is written to the store (the audio itself updates every tick). */
const VOCAL_MASHUP_STATUS_INTERVAL_MS = 250;
const ECHO_DELAY_SEC = 0.22;
const ECHO_FEEDBACK = 0.35;
const ECHO_WET_LEVEL = 0.6;

// Halloween 3-layer ambient background (spec: "low volume (0.2-0.3)",
// "auto-crossfade into the next loop before they end"). Layer 3 of the
// Spooky Music system — independent of both the deck crossfade (layer 1)
// and the AI-matched transition FX (layer 2, see startFxOverlayLayer).
// Its level is the "Ambience" slider (store.ambienceLevel, default 0.25)
// times a duck ratio — see lib/layerMix.ts for the ducking rules.
const AMBIENT_FADE_SEC = 1.5;
/** After a mid-track ambience effect fires, the Spooky Music DJ's random effect waits this long so the two don't stack. */
const AMBIENCE_STACK_GUARD_SEC = 8;
const AMBIENT_CROSSFADE_LEAD_SEC = 2;

/** The URL a deck plays or decodes for a song: its built instrumental when Instrumental mode is on and one exists, else the song itself (always the song while VOCAL_SPLIT_ENABLED is off). */
const playUrl = (track: { id: string; sourceUrl: string }): string => playbackUrl(track, useStore.getState());

/**
 * The app paused itself because the system took the audio (a long phone call, another app) and the audio is back: play again,
 * unless the user has touched play or pause since (that clears the mark) or too long has passed. Plain function, so the audio
 * context's own listener can call it.
 */
function resumeAfterInterruption(interruptedAt: { current: number | null }) {
  const at = interruptedAt.current;
  if (at == null) return;
  const state = useStore.getState();
  if (!interruptionResumable(at, Date.now()) || state.isPlaying || !state.currentTrack) {
    interruptedAt.current = null;
    return;
  }
  interruptedAt.current = null;
  useStore.setState({ isPlaying: true });
}

export function DualDeckStage() {
  const audioARef = useRef<HTMLAudioElement>(null);
  const audioBRef = useRef<HTMLAudioElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  /** When the app paused itself because the system stopped the audio (Date.now()), or null: the mark that lets the music start again when the audio comes back. */
  const interruptedAtRef = useRef<number | null>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const deckNodesRef = useRef<Record<DeckId, DeckNodes | null>>({ A: null, B: null });
  // Survives the graph-building effect's cleanup (see below) so React
  // Strict Mode's dev-only mount→cleanup→mount cycle never rebuilds the
  // audio graph on the same <audio> elements.
  const graphCacheRef = useRef<{
    ctx: AudioContext;
    masterGain: GainNode;
    decks: Record<DeckId, DeckNodes>;
  } | null>(null);
  const loadedTrackId = useRef<Record<DeckId, string | null>>({ A: null, B: null });
  // The next song, loaded into the idle deck ahead of its transition (preloadNextTrack), so the transition finds it ready instead of starting to fetch it.
  const preloadedRef = useRef<{ deckId: DeckId; trackId: string; url: string } | null>(null);
  // When an automatic transition began waiting for that preloaded song to be ready (shouldHoldForIncoming), ms; null when it is not waiting.
  const incomingHoldSinceRef = useRef<number | null>(null);
  const transitionRef = useRef<ActiveTransition | null>(null);
  // Tracks the last mid-track ambience trigger per-track (reset whenever the
  // active track changes) so shouldTriggerAmbience() can enforce a cooldown.
  const ambienceStateRef = useRef<{ trackId: string | null; lastTriggeredSec: number | null }>({
    trackId: null,
    lastTriggeredSec: null,
  });
  const activeDeckRef = useRef<DeckId>("A");
  // Background analysis (see the analysis effect) runs one track at a time: `analyzingIdRef` is the track being
  // analysed right now, and `analysisTick` re-runs the effect when it finishes so the next track in line can start.
  const analyzingIdRef = useRef<string | null>(null);
  const [analysisTick, setAnalysisTick] = useState(0);
  const lyricsFetchingRef = useRef<Set<string>>(new Set());
  const stemCheckingRef = useRef<Set<string>>(new Set());
  const aiPickRequestedForRef = useRef<string | null>(null);
  /** Keyed "currentTrackId:nextTrackId" so a new pick is requested exactly once per upcoming-transition pairing — a plain nextTrack.id key would miss a reorder back to a pairing already requested for a different currentTrack. */
  const aiFxPickRequestedForRef = useRef<string | null>(null);
  // Halloween ambient background layer (layer 3) — two alternating
  // HTMLAudioElement/GainNode slots so one can crossfade into the other
  // before the first ends, same two-slot-ping-pong shape a native loop
  // player would use. Lazily created (createMediaElementSource can only
  // ever be called once per element) and reused for the component's
  // lifetime once built.
  const ambientSlotsRef = useRef<{ A: AmbientSlot | null; B: AmbientSlot | null }>({ A: null, B: null });
  const activeAmbientSlotRef = useRef<"A" | "B">("A");
  const ambientRunningRef = useRef(false);
  const ambientCrossfadingRef = useRef(false);
  const ambientCurrentFxIdRef = useRef<string | null>(null);
  // Which duck state (lib/layerMix.ts) the loop's gain is currently at, the
  // Ambience slider value that was last applied, the track a loop was last
  // picked for (so a new track triggers exactly one new pick), and a guard
  // for an AI pick that's still in flight.
  const ambientDuckStateRef = useRef<AmbientDuckState>("normal");
  const ambientLastLevelRef = useRef<number | null>(null);
  const ambientLastTrackIdRef = useRef<string | null>(null);
  const ambientBusyRef = useRef(false);
  // The AI-picked transition FX that is audibly playing right now (if any):
  // its gain node and the unscaled gain, so the FX slider can re-scale it live.
  // Several can overlap (back-to-back transitions). `audible` flips true when
  // the sound actually starts (it can be scheduled up to the window in), via
  // `timer`.
  // Random effects (player-bar FX button + Spooky Music DJ moments): per-track decision memory, the
  // FX that played last, the one lined up (and pre-decoding) to play next, and
  // the sources currently sounding so teardown can stop them.
  // `failed` = files that wouldn't load this session (skipped from then on);
  // `poolMemo` = the filtered pool, reused until the library or `failed` changes.
  const spookyFxRef = useRef<{
    trackId: string | null;
    state: SpookyFxState;
    lastFxId: string | null;
    next: FxSound | null;
    failed: Set<string>;
    poolMemo: { library: FxSound[]; spooky: boolean; failedCount: number; pool: FxSound[] } | null;
  }>({
    trackId: null,
    state: { lastPlayedSec: null, lastRollSec: null },
    lastFxId: null,
    next: null,
    failed: new Set(),
    poolMemo: null,
  });
  const spookyFxSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  // Beat-matched FX (lib/fxCues.ts, lib/ai-fx-plan.ts, lib/fxScheduler.ts): the plan the audio engineer and the AI DJ made
  // for the playing song, which effects in it were already scheduled (`done`, kept for the song so a seek back doesn't
  // lose track), and the clock time a scheduled effect has yet to start at (`pendingAtCtx`), so a pause or a skip can cancel it.
  const smartFxRef = useRef<{
    trackId: string | null;
    key: string;
    status: "idle" | "planning" | "ready";
    plan: PlannedFx[];
    /** Ids scheduled and not given up on: not scheduled again. Un-marked when a schedule is cancelled or never started, so it can still be retried in time. */
    done: Set<string>;
    /** What really got scheduled this song, in song time: a re-plan counts these against its cap and spacing. */
    played: { id: string; startSec: number; endSec: number }[];
    /** The effect scheduled but not yet sounding, and when it will (audio clock). */
    pendingId: string | null;
    pendingAtCtx: number | null;
    /** When our effect that is sounding now ends (audio clock), so a transition can fade it. */
    activeUntilCtx: number | null;
    lastTimeSec: number | null;
    planAbort: AbortController | null;
    recent: string[];
  }>({
    trackId: null,
    key: "",
    status: "idle",
    plan: [],
    done: new Set(),
    played: [],
    pendingId: null,
    pendingAtCtx: null,
    activeUntilCtx: null,
    lastTimeSec: null,
    planAbort: null,
    recent: [],
  });
  // Decoded random effects (in-flight promises included), bounded — see decodeSpookyFx.
  const spookyBuffersRef = useRef(new BoundedCache<Promise<AudioBuffer>>(SPOOKY_FX_CACHE_MAX));
  const fxLiveRef = useRef<Set<LiveFx>>(new Set());
  // The ONE dedicated FX layer (player-bar FX button, Auto FX, DJ moments): the sound playing now, so a second press
  // can fade it out and a new sound can replace it. `fxLoadRef` = whether a sound is still decoding and which request
  // is the live one (lib/fxLayer.ts), so a press that cancels a still-decoding request makes it stand down.
  const fxLayerRef = useRef<{
    source: AudioBufferSourceNode;
    gain: GainNode;
    live: LiveFx;
  } | null>(null);
  const fxLoadRef = useRef<FxLoadState>(FX_LOAD_IDLE);
  // Auto FX (lib/autoFx.ts): the peak/valley tracking state and the current track's energy profile (recomputed when its waveform data changes).
  const autoFxRef = useRef<{ state: AutoFxState; peaks: number[] | null; profile: number[] }>({
    state: INITIAL_AUTO_FX_STATE,
    peaks: null,
    profile: [],
  });
  // Pending `el.pause()` timeouts scheduled by stopAmbientLayer/the
  // crossfade-out below, keyed per slot — must be cancelled whenever that
  // same slot is about to be (re)started, or a stale timeout can pause
  // audio that was just restarted on it (e.g. Spooky Music toggling off
  // then back on within the ~1.6s fade-out window).
  const ambientPauseTimeoutsRef = useRef<{ A: ReturnType<typeof setTimeout> | null; B: ReturnType<typeof setTimeout> | null }>({
    A: null,
    B: null,
  });
  const mashupRef = useRef<ActiveMashup | null>(null);
  // True synchronously as soon as a mashup decode kicks off, before mashupRef
  // itself is populated — guards against the tick loop starting a second
  // mashup while the first is still mid-decode (an inherently async gap
  // ActiveMashup's own ref alone can't cover).
  const mashupStartingRef = useRef(false);
  // Vocal mashup: the pair ("fromId>toId") it was last attempted for (one attempt per pair; a failed attempt lets the
  // normal transition take over), and whether its buffers are being prepared (the normal triggers wait, briefly).
  const vocalMashupTriedRef = useRef<string | null>(null);
  const vocalMashupPrepRef = useRef(false);
  const mashupBufferCacheRef = useRef(new AudioBufferCache<AudioBuffer>());
  // Wall-clock (not track-relative) timestamp of the last mashup, since the
  // cooldown needs to span across tracks/transitions, not reset per-track
  // the way ambience's cooldown does.
  const mashupLastAtRef = useRef<number | null>(null);
  // Memoizes the mashup plan (which includes a randomized bars count) per
  // (current, next) track pairing so it's decided once and held stable —
  // planMashup() is otherwise re-evaluated every 500ms tick, which would
  // otherwise re-roll a fresh random duration on every single check.
  const mashupPlanCacheRef = useRef<{ pairKey: string; plan: MashupPlan | null } | null>(null);
  const vocalEchoNodesRef = useRef<Record<DeckId, VocalEchoNodes | null>>({ A: null, B: null });
  const stadiumIrRef = useRef<AudioBuffer | null>(null);
  const loopRef = useRef<ActiveLoop | null>(null);
  const manualLoopRef = useRef<ActiveManualLoop | null>(null);
  const backspinRef = useRef<ActiveBackspin | null>(null);
  const tempoRampRef = useRef<ActiveTempoRamp | null>(null);
  // True synchronously as soon as a tempo-ramp decode kicks off, before
  // tempoRampRef itself is populated — same reason mashupStartingRef exists.
  const tempoRampStartingRef = useRef(false);
  const reverseRef = useRef<ActiveReverse | null>(null);
  // Same reason mashupStartingRef/tempoRampStartingRef exist — true
  // synchronously as soon as a reverse-playback decode kicks off, before
  // reverseRef itself is populated.
  const reverseStartingRef = useRef(false);
  // Set once a pre-transition tempo ramp finishes for a given
  // `${trackId}>${nextTrackId}` pairing — tryAutoTransition consults this so
  // the eventual startTransition() call knows the outgoing deck already did
  // the tempo-matching work and skips re-ramping the incoming deck on top of it.
  const tempoRampCompletedPairRef = useRef<string | null>(null);
  // Song Sync Mode: the morph in progress; true synchronously from the moment one begins analysing (before the ref is
  // populated, same reason as mashupStartingRef); the last pair an AUTOMATIC sync was attempted for (one attempt per
  // pair — a pair that can't be morphed gets the ordinary transition); the memoized plan per pair for the trigger;
  // and the wall-clock time before which the Halloween loop stays paused after a crossfade.
  const songSyncRef = useRef<ActiveSongSync | null>(null);
  // Sound-insert transitions (lib/insertTransition.ts): the one being lined up or played, and what was used last so the DJ varies it.
  const insertRef = useRef<InsertJob | null>(null);
  const insertMemoryRef = useRef(NO_INSERT_MEMORY);
  const insertLevelsRef = useRef(new Map<string, Promise<LevelProfile | null>>());
  const songSyncStartingRef = useRef(false);
  const songSyncTriedRef = useRef<string | null>(null);
  const songSyncPlanCacheRef = useRef<{ key: string; plan: SongSyncPlan | null } | null>(null);
  const ambientResumeAfterRef = useRef(0);
  // A local track ending into a YouTube track (or vice versa) has no shared
  // audio graph to blend through, so instead of an overlapping crossfade the
  // outgoing local deck just fades to silence over the normal transition
  // window, then hands off to the queue — see fadeThenAdvance().
  const crossSourceFadeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [activeDeck, setActiveDeck] = useState<DeckId>("A");

  const currentTrack = useStore((s) => s.currentTrack);
  const queue = useStore((s) => s.queue);
  const shuffleSession = useStore((s) => s.shuffleSession);
  const stemAvailability = useStore((s) => s.stemAvailability);
  const aiFxPickId = useStore((s) => s.aiFxPickId);
  const fxLibrary = useStore((s) => s.fxLibrary);
  const activePlaylistTheme = useStore((s) => s.activePlaylistTheme);
  // Tracks added to a playlist from Add Music: analysed in the background after the playing track and the next few.
  const analysisRequests = useStore((s) => s.analysisRequests);
  const isPlaying = useStore((s) => s.isPlaying);
  const volume = useStore((s) => s.volume);
  const seekRequest = useStore((s) => s.seekRequest);
  const clearSeekRequest = useStore((s) => s.clearSeekRequest);

  const deckEl = useCallback(
    (id: DeckId): HTMLAudioElement | null => (id === "A" ? audioARef.current : audioBRef.current),
    []
  );

  useEffect(() => {
    activeDeckRef.current = activeDeck;
    useStore.getState().setActiveDeckId(activeDeck);
  }, [activeDeck]);

  const resetDeckNodes = useCallback((id: DeckId, gainValue: number) => {
    const ctx = audioCtxRef.current;
    const nodes = deckNodesRef.current[id];
    if (!ctx || !nodes) return;
    const now = ctx.currentTime;
    nodes.gain.gain.cancelScheduledValues(now);
    nodes.gain.gain.setValueAtTime(gainValue, now);
    nodes.filter.type = "allpass";
    nodes.filter.frequency.cancelScheduledValues(now);
    nodes.lowShelf.gain.cancelScheduledValues(now);
    nodes.lowShelf.gain.setValueAtTime(0, now);
    nodes.eqMid.gain.cancelScheduledValues(now);
    nodes.eqMid.gain.setValueAtTime(0, now);
    nodes.eqHigh.gain.cancelScheduledValues(now);
    nodes.eqHigh.gain.setValueAtTime(0, now);
    nodes.delaySend.gain.cancelScheduledValues(now);
    nodes.delaySend.gain.setValueAtTime(0, now);
    // Reverb Wash repurposes this same delay network with different
    // timing/feedback than Echo Out uses — restore its defaults so a later
    // echo-out on this deck sounds right again.
    nodes.delay.delayTime.cancelScheduledValues(now);
    nodes.delay.delayTime.setValueAtTime(ECHO_DELAY_SEC, now);
    nodes.delayFeedback.gain.cancelScheduledValues(now);
    nodes.delayFeedback.gain.setValueAtTime(ECHO_FEEDBACK, now);
  }, []);

  const stopOverlayNodes = useCallback((overlayNodes: OverlayNodes | null) => {
    if (!overlayNodes) return;
    const ctx = audioCtxRef.current;
    try {
      if (ctx) {
        overlayNodes.gain.gain.cancelScheduledValues(ctx.currentTime);
        overlayNodes.gain.gain.setValueAtTime(0, ctx.currentTime);
      }
      overlayNodes.source.stop();
    } catch {
      // Already stopped/scheduled to stop — harmless.
    }
  }, []);

  /** Stops an in-progress freeform beat-loop from rewinding again — the deck's own playback just continues forward untouched, since the loop never altered gain or node state, only currentTime. */
  const cancelLoop = useCallback(() => {
    const l = loopRef.current;
    if (!l) return;
    if (l.tickIntervalId != null) clearInterval(l.tickIntervalId);
    loopRef.current = null;
  }, []);

  /** Releases a real Loop In/Out (manual or "loop-hold"-transition-driven) — playback just stops being rewound and continues forward exactly as it already was, same seamless-release property ActiveLoop/cancelLoop already has. Safe to call whether or not a loop is actually active. */
  const releaseManualLoop = useCallback(() => {
    const l = manualLoopRef.current;
    if (!l) return;
    if (l.tickIntervalId != null) clearInterval(l.tickIntervalId);
    manualLoopRef.current = null;
    useStore.getState().setManualLoopState(false, null, null);
  }, []);

  const cancelTransition = useCallback(() => {
    const t = transitionRef.current;
    if (!t) return;
    if (t.tickIntervalId != null) clearInterval(t.tickIntervalId);
    const toEl = deckEl(t.toDeckId);
    if (toEl) {
      toEl.pause();
      toEl.playbackRate = 1;
    }
    const fromEl = deckEl(t.fromDeckId);
    if (fromEl) fromEl.playbackRate = 1;
    stopOverlayNodes(t.overlayNodes);
    stopOverlayNodes(t.fxOverlayNodes);
    if (t.effect === "word-play") cancelHypePhrase();
    if (t.effect === "loop-roll") cancelLoop();
    if (t.effect === "loop-hold") releaseManualLoop();
    // Reverse Tail paused fromEl to replace it with the reversed overlay —
    // an abrupt cancel needs to explicitly resume it, unlike every other
    // effect (which never paused fromEl in the first place).
    if (t.effect === "reverse-out" && fromEl) fromEl.play().catch(() => {});
    resetDeckNodes(t.toDeckId, 0);
    resetDeckNodes(t.fromDeckId, 1);
    loadedTrackId.current[t.toDeckId] = null;
    transitionRef.current = null;
    useStore.getState().setIsTransitioning(false);
    useStore.getState().setActiveTransitionRationale(null);
    useStore.getState().setActiveTransitionShortWhy(null);
  }, [deckEl, resetDeckNodes, stopOverlayNodes, cancelLoop, releaseManualLoop]);

  /** Forgets the sound insert being lined up (the pair, the position or the listener's choice changed). */
  const dropInsert = useCallback(() => {
    insertRef.current = null;
    useStore.getState().setInsertNote(null);
    useStore.getState().setInsertMixPending(false);
  }, []);

  /** Tears down an in-progress mashup cleanly (user seeked or picked a different track mid-mashup) — the idle toDeck was never touched yet, so only the buffer-voice and the still-playing fromDeck need resetting. */
  const cancelMashup = useCallback(() => {
    const m = mashupRef.current;
    if (!m) return;
    if (m.tickIntervalId != null) clearInterval(m.tickIntervalId);
    try {
      m.voice.stop();
    } catch {
      // Already stopped — harmless.
    }
    m.voiceGain.disconnect();
    if (m.instVoice) {
      try {
        m.instVoice.stop();
      } catch {
        // Already stopped — harmless.
      }
      m.instGain?.disconnect();
    }
    resetDeckNodes(m.fromDeckId, 1);
    m.releaseKeys?.forEach((key) => mashupBufferCacheRef.current.delete(key));
    mashupRef.current = null;
    useStore.getState().setVocalMashup(null);
    useStore.getState().setIsTransitioning(false);
    useStore.getState().setActiveTransitionRationale(null);
    useStore.getState().setActiveTransitionShortWhy(null);
  }, [resetDeckNodes]);

  /** Stops an in-progress backspin from continuing to drive playbackRate — restores it to 1 immediately rather than leaving the deck at whatever intermediate rate the ramp was at. */
  const cancelBackspin = useCallback(() => {
    const b = backspinRef.current;
    if (!b) return;
    clearInterval(b.intervalId);
    const el = deckEl(b.deckId);
    if (el) el.playbackRate = 1;
    backspinRef.current = null;
  }, [deckEl]);

  /** Tears down an in-progress pre-transition tempo ramp (user skipped/seeked mid-ramp) — hands playback straight back to the deck's own <audio> element at wherever the buffer-voice got to, no smoothing, same as cancelTransition/cancelMashup treat an abrupt user-initiated interruption. */
  const cancelTempoRamp = useCallback(() => {
    const r = tempoRampRef.current;
    if (!r) return;
    if (r.tickIntervalId != null) clearInterval(r.tickIntervalId);
    try {
      r.voice.stop();
    } catch {
      // Already stopped — harmless.
    }
    r.voiceGain.disconnect();
    const el = deckEl(r.deckId);
    const nodes = deckNodesRef.current[r.deckId];
    const ctx = audioCtxRef.current;
    if (el) {
      el.currentTime = r.entryTrackTimeSec + r.trackTimeElapsedSec;
      el.playbackRate = 1;
      el.play().catch(() => {});
    }
    if (nodes && ctx) {
      nodes.gain.gain.cancelScheduledValues(ctx.currentTime);
      nodes.gain.gain.setValueAtTime(1, ctx.currentTime);
    }
    tempoRampRef.current = null;
    tempoRampCompletedPairRef.current = null;
  }, [deckEl]);

  /** Tears down an in-progress Reverse Playback (user skipped/seeked, or a transition needs the deck back) — hands playback straight back to the deck's own <audio> element at the same position it was frozen at, no smoothing, same abrupt-interruption posture as cancelTempoRamp/cancelBackspin. */
  const cancelReversePlayback = useCallback(() => {
    const r = reverseRef.current;
    if (!r) return;
    try {
      r.source.onended = null;
      r.source.stop();
    } catch {
      // Already stopped/ended — harmless.
    }
    r.gain.disconnect();
    const el = deckEl(r.deckId);
    const nodes = deckNodesRef.current[r.deckId];
    const ctx = audioCtxRef.current;
    if (el) {
      el.currentTime = r.entryTrackTimeSec;
      el.play().catch(() => {});
    }
    if (nodes && ctx) {
      nodes.gain.gain.cancelScheduledValues(ctx.currentTime);
      nodes.gain.gain.setValueAtTime(1, ctx.currentTime);
    }
    reverseRef.current = null;
  }, [deckEl]);

  /** Tears down an in-progress Song Sync morph (the user skipped, sought or paused mid-morph): the voice stops, the playing track's own <audio> element takes back playback at the position the voice reached (native tempo and pitch), and the pre-rolled incoming deck is released — abrupt, like every other mid-transition interruption. */
  const cancelSongSync = useCallback(() => {
    const s = songSyncRef.current;
    if (!s) return;
    if (s.tickIntervalId != null) clearInterval(s.tickIntervalId);
    songSyncRef.current = null;
    const store = useStore.getState();
    let position: number | null = null;
    try {
      position = Math.max(0, s.voice.getPositionSec());
      s.voice.stop();
    } catch {
      // Already stopped — harmless.
    }
    s.voiceGain.disconnect();
    const fromEl = deckEl(s.fromDeckId);
    if (fromEl && store.currentTrack?.id === s.fromTrackId) {
      if (position != null) fromEl.currentTime = position;
      fromEl.playbackRate = 1;
      if (store.isPlaying) fromEl.play().catch(() => {});
    }
    const toEl = deckEl(s.toDeckId);
    if (toEl) {
      toEl.pause();
      toEl.playbackRate = 1;
    }
    resetDeckNodes(s.fromDeckId, 1);
    resetDeckNodes(s.toDeckId, 0);
    loadedTrackId.current[s.toDeckId] = null;
    store.setSongSync(null);
    store.setIsTransitioning(false);
    store.setActiveTransitionRationale(null);
    store.setActiveTransitionShortWhy(null);
  }, [deckEl, resetDeckNodes]);

  // Background analysis: the playing track and the next few queued LOCAL tracks (lib/analysisJobs.ts), estimating BPM /
  // beat grid / energy onset / key so a mix engine decision is ready before Mix Now or an auto-transition needs it.
  // Never the whole queue — starting playback from a big library queues thousands of tracks — and one track at a
  // time, since each job fetches and decodes a whole audio file. The next track in line starts when this one finishes
  // (`analysisTick`), and a track further down the queue gets its turn once it moves into the window. A job that
  // hasn't finished in ANALYSIS_JOB_TIMEOUT_MS is abandoned (and the track marked as having no analysis) so one stuck
  // fetch or decode can't hold up every track behind it.
  useEffect(() => {
    const job = pickNextAnalysisJob({
      currentTrack,
      queue,
      trackAnalysis: useStore.getState().trackAnalysis,
      inFlightId: analyzingIdRef.current,
      requested: analysisRequests,
    });
    if (!job || job.track.source !== "local") return;
    const { track, kind } = job;
    const state = useStore.getState();
    analyzingIdRef.current = track.id;
    if (kind === "fresh") state.startAnalyzing(track.id);
    const run = withTimeout(analyzeTrackFromUrl(track.sourceUrl, { sources: track }), ANALYSIS_JOB_TIMEOUT_MS, "Track analysis");
    // An "upgrade" adds the song map (src/lib/song-map.ts), silently — the server can't store one yet — and keeps the
    // persisted numbers as they are, except the tempo: analyses saved before the song map's tempo estimator was used
    // read most 120 BPM tracks as 60, so when the fresh run disagrees the whole fresh analysis replaces it (and is
    // cached server-side; never for a tempo set by hand). The empty stand-in of a failed analysis is replaced by any
    // real reading (lib/analysisJobs.ts upgradeReplacesSaved). `songMap: null` means "tried, nothing usable", so it isn't retried; left undefined
    // (WASM/fallback paths, or a failure) it would read as "never tried" and loop on the same track.
    const settled =
      kind === "upgrade"
        ? run
            .then((fresh) => {
              const state = useStore.getState();
              const saved = state.trackAnalysis[track.id];
              if (saved && upgradeReplacesSaved(saved, fresh, track.handSet?.bpm)) state.setTrackAnalysis(track.id, { ...fresh, songMap: fresh.songMap ?? null });
              else state.setTrackSongMap(track.id, fresh.songMap ?? null);
            })
            .catch(() => useStore.getState().setTrackSongMap(track.id, null))
        : run
            .then((analysis) =>
              useStore.getState().setTrackAnalysis(track.id, analysis.songMap === undefined ? { ...analysis, songMap: null } : analysis)
            )
            .catch(() => useStore.getState().setTrackAnalysis(track.id, { ...fallbackAnalysis(), songMap: null }));
    void settled
      .catch((err) => console.warn("Background analysis bookkeeping failed:", err))
      .finally(() => {
        analyzingIdRef.current = null;
        if (kind === "fresh") useStore.getState().stopAnalyzing(track.id);
        setAnalysisTick((tick) => tick + 1);
      });
  }, [currentTrack, queue, analysisTick, analysisRequests]);

  // Same reachability rule as the analysis effect above (the playing track and
  // the next few, lib/lookahead.ts), for the lyrical fingerprint
  // (track-sequencing.ts's compatibility score) — a separate effect since it's
  // an independent lookup (LRCLIB by title/artist, not decoded audio) with its
  // own once-ever-per-track cache.
  useEffect(() => {
    for (const track of reachableTracks(currentTrack, queue, LOOKUP_LOOKAHEAD)) {
      const state = useStore.getState();
      if (state.trackLyricalFingerprints[track.id] || lyricsFetchingRef.current.has(track.id)) continue;
      lyricsFetchingRef.current.add(track.id);
      getLyricalFingerprint(track.title, track.artist)
        .then((fingerprint) => {
          // A real fingerprint or a genuine "searched, nothing found" are
          // both safe to cache permanently — only a thrown error (below)
          // isn't, since that's a transient failure, not a real answer.
          useStore.getState().setLyricalFingerprint(track.id, fingerprint ?? { words: new Set(), moodTags: new Set() });
        })
        .catch(() => {
          // Network/parse failure — don't cache a negative; a later session tries again.
        })
        .finally(() => {
          lyricsFetchingRef.current.delete(track.id);
        });
    }
  }, [currentTrack, queue]);

  // Same reachability rule again, for whether a track already has a real,
  // ready isolated vocal stem (StemSeparationJob, separated via the
  // library's own "Separate Stems" button — never triggered from here).
  // Reuses the existing GET /api/tracks/[id]/stems endpoint as-is: a track
  // with no job at all 404s cheaply (no Replicate call), a resolved job
  // answers straight from Postgres. Once checked, cached forever — same
  // "once-ever-per-track" contract as trackAnalysis/trackLyricalFingerprints
  // above, so a track whose stems finish separating after this cache
  // already recorded "not ready" won't be picked up until it cycles back
  // into the queue. Only gates the "vocal-layering" transition's
  // eligibility (see the excludeTransitionIds merges below) — no other
  // effect.
  useEffect(() => {
    for (const track of reachableTracks(currentTrack, queue, LOOKUP_LOOKAHEAD)) {
      if (track.source !== "local") continue; // only local tracks can ever have stems
      const state = useStore.getState();
      if (state.stemAvailability[track.id] !== undefined || stemCheckingRef.current.has(track.id)) continue;
      stemCheckingRef.current.add(track.id);
      fetch(`/api/tracks/${track.id}/stems`)
        .then((res) => (res.ok ? res.json() : null))
        .then((job: { status?: string; vocalsUrl?: string | null } | null) => {
          useStore.getState().setStemAvailability(track.id, job?.status === "ready" ? (job.vocalsUrl ?? null) : null);
        })
        .catch(() => useStore.getState().setStemAvailability(track.id, null))
        .finally(() => stemCheckingRef.current.delete(track.id));
    }
  }, [currentTrack, queue]);

  // AI DJ next-track pick (lib/ai-dj.ts via store.ts's requestAiNextPick):
  // once per new currentTrack, while a shuffle session is active, ask
  // Claude to reorder the front of the queue. Guarded by a ref (not just
  // the dependency array) so a re-render that doesn't actually change
  // currentTrack.id — e.g. shuffleSession's object identity changing from
  // an unrelated extend — never fires a duplicate request for the same
  // track.
  useEffect(() => {
    if (!currentTrack || !shuffleSession) return;
    if (aiPickRequestedForRef.current === currentTrack.id) return;
    aiPickRequestedForRef.current = currentTrack.id;
    void useStore.getState().requestAiNextPick();
  }, [currentTrack, shuffleSession]);

  // Once the immediately-next queued track is known to have a ready vocal
  // stem, eagerly fetch+decode it into an AudioBuffer — only ever for
  // queue[0], not the whole queue, since it's the only track that could
  // actually start a transition soon. Shares mashupBufferCacheRef (keyed by
  // URL) with the mashup engine's own decodeTrackBuffer, so this never
  // double-decodes if a later mashup happens to reuse the same URL. Decode
  // is fire-and-forget: startTransition reads straight from the cache and
  // simply skips the vocal-layer overlay (falls back to a plain blend) if
  // this hasn't resolved yet by the time it's needed.
  useEffect(() => {
    const nextTrack = queue[0];
    const url = nextTrack ? stemAvailability[nextTrack.id] : null;
    const ctx = audioCtxRef.current;
    if (!url || !ctx || mashupBufferCacheRef.current.get(url)) return;
    fetch(url)
      .then((res) => res.arrayBuffer())
      .then((arrayBuffer) => ctx.decodeAudioData(arrayBuffer))
      .then((buffer) => {
        mashupBufferCacheRef.current.set(url, buffer);
      })
      .catch(() => {
        // Left uncached — startTransition's cache read just comes up empty and skips the overlay.
      });
  }, [queue, stemAvailability]);

  // The automatic DJ moves (all behind their own flags, all off by default). Each runs in the one shared loop (useDjMoveLoop): while a song plays
  // with its analysis ready and no transition running, it plans a move from the song's grid, energy and tempo and schedules it on the audio clock.
  // With a flag off its loop does nothing at all.
  const djMoveRefs = { audioCtxRef, masterGainRef, deckNodesRef, activeDeckRef, deckEl };

  // DJ EQ (lib/djEq.ts): a low cut into a build, the bass back on the drop (always undone), a high lift in a peak. At most one move per eight bars.
  const eqState = useRef<{ lastMoveAtSec: number | null; cutAtSec: number | null; cutEndsAtCtx: number | null; returnEndsAtCtx: number | null }>({ lastMoveAtSec: null, cutAtSec: null, cutEndsAtCtx: null, returnEndsAtCtx: null });
  useDjMoveLoop<DeckNodes>({
    enabled: DJ_EQ_ENABLED,
    intervalMs: 250,
    ...djMoveRefs,
    onTick: ({ analysis, ctx, nodes, other, el, durationSec, newSong, moves }) => {
      if (newSong) eqState.current = { lastMoveAtSec: null, cutAtSec: null, cutEndsAtCtx: null, returnEndsAtCtx: null };
      if (!moves.settings.djEq) {
        // switched off while the DJ's own low cut is on: bring the bass back now, not at the drop (and not never, when the return is not planned yet)
        if (djHoldsBass(eqState.current, ctx.currentTime)) {
          releaseLowCut(nodes.lowShelf.gain, ctx.currentTime);
          eqState.current.cutAtSec = null;
          eqState.current.returnEndsAtCtx = null;
        }
        return;
      }
      // the listener has the EQ for a few bars after touching the EQ board: the DJ keeps its hands off, then goes back to its own moves. The one exception is
      // a low cut the DJ made itself (cutAtSec is set; the listener taking the bass clears it): bringing that bass back is never left undone.
      if (eqState.current.cutAtSec == null && handoffActive(useEqBoard.getState().touchedAtMs, Date.now(), analysis.bpm)) return;
      const move = runDjEqTick({
        analysis,
        durationSec,
        currentTimeSec: el.currentTime,
        lastMoveAtSec: eqState.current.lastMoveAtSec,
        cutAtSec: eqState.current.cutAtSec,
        cutEndsAtCtx: eqState.current.cutEndsAtCtx,
        currentLowDb: nodes.lowShelf.gain.value,
        target: { lowShelfGain: nodes.lowShelf.gain, highShelfGain: nodes.eqHigh.gain, incomingLowShelfGain: other?.lowShelf.gain ?? null },
        ctxNow: ctx.currentTime,
        playbackRate: el.playbackRate || 1,
        enabled: true,
      });
      if (!move) return;
      // a low cut stays on the books until the bass is brought back
      const cutAtSec = move.kind === "low-cut-into-build" ? move.startSec : move.kind === "bass-return-on-drop" ? null : eqState.current.cutAtSec;
      const cutEndsAtCtx = move.kind === "low-cut-into-build" ? move.endsAtCtx : eqState.current.cutEndsAtCtx;
      const returnEndsAtCtx = move.kind === "bass-return-on-drop" ? move.endsAtCtx : eqState.current.returnEndsAtCtx;
      eqState.current = { lastMoveAtSec: move.startSec, cutAtSec, cutEndsAtCtx, returnEndsAtCtx };
      // the hand-off is over (the tick above would have returned): whatever the listener left on the board is no longer what the deck is doing
      useEqBoard.getState().releaseBands([...(move.lowDb !== undefined ? (["low"] as const) : []), ...(move.highDb !== undefined ? (["high"] as const) : [])]);
      moves.setReadout("eq", `${move.kind.replace(/-/g, " ")} (${move.reason})`);
    },
  });

  // More DJ moves over a song (lib/djSongMoves.ts), under the same "DJ EQ moves" switch: a high-pass filter sweep into a drop, and a one-bar mid dip before the next
  // one, each on the build/drop pairs the song's analysis found. Held off for the hand-off after a touch of the EQ board, like the EQ moves. The filter's type
  // cannot be scheduled, so the move is handed over only when it is about to begin, and the filter goes back to neutral just after it.
  const songMoveState = useRef<{ lastMoveAtSec: number | null }>({ lastMoveAtSec: null });
  useDjMoveLoop<DeckNodes>({
    enabled: DJ_EQ_ENABLED,
    intervalMs: 150,
    ...djMoveRefs,
    onTick: ({ analysis, ctx, nodes, el, durationSec, newSong, moves }) => {
      if (newSong) songMoveState.current = { lastMoveAtSec: null };
      if (!moves.settings.djEq) return;
      if (handoffActive(useEqBoard.getState().touchedAtMs, Date.now(), analysis.bpm)) return;
      const move = planSongMove({ analysis, durationSec, currentTimeSec: el.currentTime, lastMoveAtSec: songMoveState.current.lastMoveAtSec });
      if (!move) return;
      const rate = Math.max(0.1, el.playbackRate || 1);
      const startCtx = ctx.currentTime + (move.startSec - el.currentTime) / rate;
      const dropCtx = ctx.currentTime + (move.dropSec - el.currentTime) / rate;
      const filter = nodes.filter;
      const endCtx = applySongMove({ filterFrequency: filter.frequency, setFilterType: (type) => { filter.type = type; }, midGain: nodes.eqMid.gain }, move, startCtx, dropCtx, ctx.currentTime);
      songMoveState.current.lastMoveAtSec = move.startSec;
      const text = `${SONG_MOVE_LABELS[move.kind]} (${move.reason})`;
      if (move.kind === "filter-sweep-into-drop") {
        useDjActivity.getState().push("filter", text);
        // back to neutral once the sweep has let go (a mix that has begun since owns the filter and sets it itself)
        window.setTimeout(() => {
          if (!useStore.getState().isTransitioning && filter.type === "highpass") filter.type = "allpass";
        }, Math.max(0, (endCtx - ctx.currentTime) * 1000) + 50);
      } else {
        useEqBoard.getState().releaseBands(["mid"]);
        moves.setReadout("eq", text);
      }
    },
  });

  // The mini EQ board (lib/eqBoard.ts): what the listener plays by hand is written to the playing deck's three EQ filters, band by band as each changes. A
  // change cancels the DJ's own scheduled move on that band, and drops a low cut the DJ had not yet undone (the listener has the bass now). A new song starts flat
  // (the deck's filters are reset with it). The board is read-only while a mix is running: the transition owns the filters then.
  useEffect(() => {
    let prev = { values: useEqBoard.getState().values, kills: useEqBoard.getState().kills, seq: useEqBoard.getState().userSeq };
    return useEqBoard.subscribe((s) => {
      const before = prev;
      prev = { values: s.values, kills: s.kills, seq: s.userSeq };
      // only the listener's own changes are written; the board going flat by itself (a new song, the DJ taking over) must not undo the DJ's moves
      if (s.userSeq === before.seq) return;
      const ctx = audioCtxRef.current;
      const nodes = deckNodesRef.current[activeDeckRef.current];
      if (!ctx || !nodes || useStore.getState().isTransitioning) return;
      const now = ctx.currentTime;
      const params: Record<EqBand, AudioParam> = { low: nodes.lowShelf.gain, mid: nodes.eqMid.gain, high: nodes.eqHigh.gain };
      for (const band of EQ_BANDS) {
        const target = bandTarget(s, band);
        if (target === bandTarget(before, band)) continue;
        const param = params[band];
        param.cancelScheduledValues(now);
        param.setValueAtTime(param.value, now);
        param.linearRampToValueAtTime(target, now + 0.03);
        if (band === "low") {
          eqState.current.cutAtSec = null;
          eqState.current.returnEndsAtCtx = null;
        }
      }
    });
  }, [audioCtxRef, deckNodesRef, activeDeckRef]);
  useEffect(() => {
    const board = useEqBoard.getState();
    // Only a mix resets the decks' own filters. A song that starts any other way (Next, picking a song) would keep what the listener left on the EQ, with the
    // board saying flat, so write flat to both decks here. A mix that is running resets its decks itself when it ends.
    const touched = board.touchedAtMs != null || EQ_BANDS.some((b) => board.held[b] || board.kills[b] || board.values[b] !== 0);
    const ctx = audioCtxRef.current;
    if (touched && ctx && !useStore.getState().isTransitioning) {
      for (const id of ["A", "B"] as const) {
        const nodes = deckNodesRef.current[id];
        if (!nodes) continue;
        for (const param of [nodes.lowShelf.gain, nodes.eqMid.gain, nodes.eqHigh.gain]) {
          param.cancelScheduledValues(ctx.currentTime);
          param.setValueAtTime(0, ctx.currentTime);
        }
      }
      eqState.current.cutAtSec = null;
      eqState.current.returnEndsAtCtx = null;
    }
    board.resetForNewSong();
  }, [currentTrack?.id, audioCtxRef, deckNodesRef]);

  // Stutter (lib/stutter.ts): at an energy peak or a drop, not in the first 32 bars after a song takes over, no more than once every 16 bars, never in the last 30 seconds of a song or on a deck that is
  // being faded; the deck's own delay line repeats one slice on the beat. The "Stutter now" button does the same on the next beat.
  const stutterState = useRef<{ lastMoveAtSec: number | null; playingSinceSec: number; handledManual: number }>({ lastMoveAtSec: null, playingSinceSec: 0, handledManual: 0 });
  useDjMoveLoop<DeckNodes>({
    enabled: STUTTER_ENABLED,
    intervalMs: 100,
    ...djMoveRefs,
    onSkip: () => {
      stutterState.current.handledManual = useDjMoves.getState().manualStutterRequestId; // a press while nothing plays is dropped, not saved up
    },
    onTick: ({ track, analysis, ctx, nodes, el, durationSec, newSong, moves, store }) => {
      if (newSong) stutterState.current.lastMoveAtSec = null;
      // where this song was when it took over (this loop does not run during a mix); a seek back to before that moves it back too
      stutterState.current.playingSinceSec = newSong ? el.currentTime : Math.min(stutterState.current.playingSinceSec, el.currentTime);
      const manual = moves.manualStutterRequestId !== stutterState.current.handledManual;
      stutterState.current.handledManual = moves.manualStutterRequestId;
      // a deck that is being faded (a mix in or out has begun) is left alone: the stutter writes this deck's fade level
      if (nodes.gain.gain.value < STUTTER_MIN_DECK_LEVEL) return;
      const genre = track.source === "local" ? track.genre : null;
      const run = (move: StutterMove) => {
        const startCtx = ctx.currentTime + (move.startSec - el.currentTime) / Math.max(0.1, el.playbackRate || 1);
        scheduleStutter(
          { delaySendGain: nodes.delaySend.gain, delayTime: nodes.delay.delayTime, feedbackGain: nodes.delayFeedback.gain, dryGain: nodes.gain.gain },
          move,
          startCtx,
          ctx.currentTime,
          { delayTime: ECHO_DELAY_SEC, feedback: ECHO_FEEDBACK, send: 0, dry: nodes.gain.gain.value }
        );
        stutterState.current.lastMoveAtSec = move.startSec;
        moves.setReadout("stutter", move.reason);
      };
      if (manual) {
        const move = manualStutter({ analysis, currentTimeSec: el.currentTime, durationSec, genre, mode: store.djMode, note: stutterNoteFor(moves.settings.stutterNote) });
        if (move) run(move);
        return;
      }
      if (!moves.settings.stutter) return;
      const move = planStutter({
        analysis,
        durationSec,
        currentTimeSec: el.currentTime,
        lastMoveAtSec: stutterState.current.lastMoveAtSec,
        playingSinceSec: stutterState.current.playingSinceSec,
        genre,
        mode: store.djMode,
        frequency: moves.settings.stutterFrequency,
        note: stutterNoteFor(moves.settings.stutterNote),
      });
      if (move) run(move);
    },
  });

  // Scratching over a song (lib/scratch.ts): in hip-hop, rap and electronic, at an occasion that leans in, with the energy there, a one-bar pattern of
  // 1/4, 1/8 or 1/16 notes starts on the next phrase boundary, stretched to the tempo and pitched to the key of the song. The scratch as a transition
  // bridge (shouldScratchBridge, planScratchBridge) is planned and tested but not yet handed to the transition engine.
  const scratchState = useRef<{ lastMoveAtSec: number | null }>({ lastMoveAtSec: null });
  useDjMoveLoop<DeckNodes>({
    enabled: SCRATCH_ENABLED,
    intervalMs: 250,
    ...djMoveRefs,
    onTick: ({ track, analysis, ctx, master, el, durationSec, newSong, moves, store }) => {
      if (newSong) scratchState.current.lastMoveAtSec = null;
      if (!master || !moves.settings.scratch) return;
      const move = planScratchOverSong({
        analysis,
        durationSec,
        currentTimeSec: el.currentTime,
        lastMoveAtSec: scratchState.current.lastMoveAtSec,
        genre: track.source === "local" ? track.genre : null,
        mode: store.djMode,
        frequency: moves.settings.scratchFrequency,
        volume: moves.settings.scratchVolume,
        stems: { vocals: Boolean(store.stemAvailability[track.id]) },
      });
      if (!move) return;
      const startCtx = ctx.currentTime + (move.startSec - el.currentTime) / Math.max(0.1, el.playbackRate || 1);
      const played = playScratch(ctx, master, move, startCtx);
      scratchState.current.lastMoveAtSec = move.startSec;
      moves.setReadout("scratch", `${move.reason} (${played.source})`);
    },
  });

  // AI-matched transition FX (lib/ai-fx.ts via store.ts's requestAiFxPick):
  // once per new (currentTrack, queue[0]) pairing, ask Claude to pick the
  // best FX sound from the user's library for the upcoming transition.
  // Unlike the AI next-track pick above, this isn't gated on an active
  // shuffle session — any transition (shuffle or plain queue) can carry a
  // matched FX. Same ref-guard shape, keyed on both track ids since either
  // one changing means a different upcoming transition.
  useEffect(() => {
    const nextTrack = queue[0];
    if (!currentTrack || !nextTrack) return;
    const key = `${currentTrack.id}:${nextTrack.id}`;
    if (aiFxPickRequestedForRef.current === key) return;
    aiFxPickRequestedForRef.current = key;
    void useStore.getState().requestAiFxPick();
  }, [currentTrack, queue]);

  // Once the AI FX pick resolves to a real fxId, eagerly fetch+decode its
  // audio into an AudioBuffer — same fire-and-forget, shared-cache pattern
  // as the vocal-stem prefetch above. startTransition reads straight from
  // the cache and simply skips the FX overlay if this hasn't resolved yet.
  useEffect(() => {
    // Only a sound the active playlist may use is fetched: a pick made in Spooky Music is dropped if the playlist changed since.
    const fx = aiFxPickId ? getEligibleFX(fxLibrary, activePlaylistTheme === "spooky").find((f) => f.id === aiFxPickId) : null;
    const url = fx?.sourceUrl ?? null;
    const ctx = audioCtxRef.current;
    if (!url || !ctx || mashupBufferCacheRef.current.get(url)) return;
    fetch(url)
      .then((res) => res.arrayBuffer())
      .then((arrayBuffer) => ctx.decodeAudioData(arrayBuffer))
      .then((buffer) => {
        mashupBufferCacheRef.current.set(url, buffer);
      })
      .catch(() => {
        // Left uncached — startTransition's cache read just comes up empty and skips the FX overlay.
      });
  }, [aiFxPickId, fxLibrary, activePlaylistTheme]);

  // Build the Web Audio graph once per <audio> element pair, ever. Each
  // deck: <audio> -> MediaElementSource -> BiquadFilter (neutral "allpass"
  // unless a transition needs EQ/filter automation) -> Gain (crossfade
  // progress only) -> master Gain (live volume) -> destination, plus a
  // small always-present delay/feedback send used only for "echo out"
  // transitions.
  useEffect(() => {
    const elA = audioARef.current;
    const elB = audioBRef.current;
    if (!elA || !elB) return;

    // A media element can only ever be bound to one MediaElementSourceNode
    // for its entire lifetime — even across a brand new AudioContext once
    // the original one closes. React Strict Mode's dev-only mount →
    // cleanup → mount cycle reuses these same <audio> DOM nodes, so if
    // cleanup closed the context and this ran a second time, the second
    // `createMediaElementSource` call would throw. Caching the graph in a
    // ref that cleanup doesn't clear sidesteps that entirely.
    if (!graphCacheRef.current) {
      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioContextCtor();
      // The OS suspends the context when the screen locks, a call comes in or the app is backgrounded ("interrupted" on
      // iOS). The app's own state still says "playing" and nothing used to start it again, so the sound stayed gone:
      // wake it as soon as it stops, and again on every touch, return to the page and tick (wakeAudioContext below).
      ctx.addEventListener("statechange", () => {
        if (shouldResumeContext(ctx.state, useStore.getState().isPlaying)) ctx.resume().catch(() => {});
        // The OS gave the audio back (a call ended) after the app had paused itself: carry on.
        if (ctx.state === "running") resumeAfterInterruption(interruptedAtRef);
      });
      // Load the tempo/pitch stretcher worklet now so voices created later (synchronously) can use it; if it is
      // unavailable they fall back to the main-thread voice.
      void preloadTimeStretch(ctx);

      const masterGain = ctx.createGain();
      masterGain.gain.value = useStore.getState().volume;
      masterGain.connect(ctx.destination);

      function buildDeckNodes(el: HTMLAudioElement, initialGain: number): DeckNodes {
        const source = ctx.createMediaElementSource(el);

        const lowShelf = ctx.createBiquadFilter();
        lowShelf.type = "lowshelf";
        lowShelf.frequency.value = 150;
        lowShelf.gain.value = 0;
        const eqMid = ctx.createBiquadFilter();
        eqMid.type = "peaking";
        eqMid.frequency.value = 1000;
        eqMid.Q.value = 1;
        eqMid.gain.value = 0;
        const eqHigh = ctx.createBiquadFilter();
        // 3000Hz deliberately lines up with eq-kill's own "top" cutoff
        // (3500Hz) — the same sonic territory this codebase already treats
        // as "the highs."
        eqHigh.type = "highshelf";
        eqHigh.frequency.value = 3000;
        eqHigh.gain.value = 0;
        const filter = ctx.createBiquadFilter();
        filter.type = "allpass";
        const gain = ctx.createGain();
        gain.gain.value = initialGain;
        const delaySend = ctx.createGain();
        delaySend.gain.value = 0;
        const delay = ctx.createDelay(1);
        delay.delayTime.value = ECHO_DELAY_SEC;
        const delayFeedback = ctx.createGain();
        delayFeedback.gain.value = ECHO_FEEDBACK;
        const meterAnalyser = ctx.createAnalyser();
        meterAnalyser.fftSize = 256;

        source.connect(lowShelf);
        lowShelf.connect(eqMid);
        eqMid.connect(eqHigh);
        eqHigh.connect(filter);
        filter.connect(gain);
        gain.connect(masterGain);
        gain.connect(meterAnalyser); // metering tap only — analyser has no further output

        filter.connect(delaySend);
        delaySend.connect(delay);
        delay.connect(delayFeedback);
        delayFeedback.connect(delay);
        delay.connect(masterGain);

        return {
          source,
          meterAnalyser,
          lowShelf,
          eqMid,
          eqHigh,
          filter,
          gain,
          delaySend,
          delay,
          delayFeedback,
        };
      }

      graphCacheRef.current = {
        ctx,
        masterGain,
        decks: {
          A: buildDeckNodes(elA, 1),
          B: buildDeckNodes(elB, 0),
        },
      };
    }

    const graph = graphCacheRef.current;
    audioCtxRef.current = graph.ctx;
    masterGainRef.current = graph.masterGain;
    deckNodesRef.current = graph.decks;
    setEngineOutput(graph.ctx, graph.masterGain); // the DJ board's pads play through this graph while a song is loaded (lib/padOutput.ts)

    return () => {
      // Intentionally does not close the AudioContext or clear
      // graphCacheRef — see the comment above. This component stays
      // mounted for the app's lifetime, so the "real" teardown happens
      // when the tab itself goes away.
      audioCtxRef.current = null;
      deckNodesRef.current = { A: null, B: null };
      masterGainRef.current = null;
      clearEngineOutput();
    };
  }, []);

  // Eagerly decode the CURRENT track's own audio (not the next one) so the
  // "Reverse Tail" transition — which needs to reverse the outgoing deck's
  // own recent audio — has a ready buffer by the time a transition might
  // pick it, without stalling startTransition's synchronous dispatch to
  // decode on demand. Same shared, URL-keyed mashupBufferCacheRef as the
  // vocal-layer pre-decode effect and the mashup/tempo-ramp engines
  // themselves — never double-decodes the same URL twice. Declared after
  // the graph-building effect above (not before it) so audioCtxRef.current
  // is already populated the very first time this runs, even when
  // currentTrack is already set on mount — effects run in declaration
  // order within the same commit, so ordering here is load-bearing, not
  // cosmetic.
  useEffect(() => {
    if (!currentTrack || currentTrack.source !== "local") return;
    const url = currentTrack.sourceUrl;
    const ctx = audioCtxRef.current;
    if (!ctx || mashupBufferCacheRef.current.get(url)) return;
    fetch(url)
      .then((res) => res.arrayBuffer())
      .then((arrayBuffer) => ctx.decodeAudioData(arrayBuffer))
      .then((buffer) => {
        mashupBufferCacheRef.current.set(url, buffer);
      })
      .catch(() => {
        // Left uncached — the reverse-tail dispatch just skips the overlay (plain blend instead).
      });
  }, [currentTrack]);

  // Core transition machinery + auto-DJ lookahead + Mix Now subscription.
  useEffect(() => {
    function handleEnded(deckId: DeckId) {
      if (transitionRef.current || mashupRef.current) return;
      if (deckId !== activeDeckRef.current) return;
      useStore.getState().next();
    }

    function applyTransitionEffect(plan: TransitionPlan, fromDeckId: DeckId, toDeckId: DeckId) {
      const ctx = audioCtxRef.current;
      const fromNodes = deckNodesRef.current[fromDeckId];
      const toNodes = deckNodesRef.current[toDeckId];
      if (!ctx || !fromNodes || !toNodes) return;
      const now = ctx.currentTime;

      if (plan.effect === "highpass-sweep") {
        fromNodes.filter.type = "highpass";
        fromNodes.filter.frequency.cancelScheduledValues(now);
        fromNodes.filter.frequency.setValueAtTime(20, now);
        fromNodes.filter.frequency.linearRampToValueAtTime(300, now + plan.windowSec * 0.5);
      } else if (plan.effect === "lowpass-sweep") {
        toNodes.filter.type = "lowpass";
        toNodes.filter.frequency.cancelScheduledValues(now);
        toNodes.filter.frequency.setValueAtTime(200, now);
        toNodes.filter.frequency.linearRampToValueAtTime(20000, now + plan.windowSec);
      } else if (plan.effect === "echo-tail") {
        fromNodes.delaySend.gain.cancelScheduledValues(now);
        fromNodes.delaySend.gain.setValueAtTime(0, now + plan.windowSec * 0.6);
        fromNodes.delaySend.gain.linearRampToValueAtTime(
          ECHO_WET_LEVEL,
          now + plan.windowSec
        );
      } else if (plan.effect === "eq-kill") {
        // Manual, abrupt EQ-kill steps — snapped (not swept), unlike the
        // continuous highpass/lowpass sweeps above: a DJ's hand kills the
        // bass knob, then the highs, as two discrete gestures.
        fromNodes.lowShelf.gain.cancelScheduledValues(now);
        fromNodes.lowShelf.gain.setValueAtTime(0, now + plan.windowSec * 0.35);
        fromNodes.lowShelf.gain.setValueAtTime(-30, now + plan.windowSec * 0.35 + 0.02);
        fromNodes.filter.type = "highpass";
        fromNodes.filter.frequency.cancelScheduledValues(now);
        fromNodes.filter.frequency.setValueAtTime(20, now + plan.windowSec * 0.7);
        fromNodes.filter.frequency.setValueAtTime(3500, now + plan.windowSec * 0.7 + 0.02);
      } else if (plan.effect === "reverb-wash") {
        // Approximated with a short, dense, high-feedback delay loop rather
        // than a true convolution reverb — the same per-deck delay network
        // Echo Out uses, just retuned for a blurred wash instead of a
        // discrete repeat. resetDeckNodes() restores the echo defaults
        // afterward so a later echo-out on this deck isn't affected.
        fromNodes.delay.delayTime.cancelScheduledValues(now);
        fromNodes.delay.delayTime.setValueAtTime(0.06, now);
        fromNodes.delayFeedback.gain.cancelScheduledValues(now);
        fromNodes.delayFeedback.gain.setValueAtTime(0.6, now);
        fromNodes.delaySend.gain.cancelScheduledValues(now);
        fromNodes.delaySend.gain.setValueAtTime(0, now);
        fromNodes.delaySend.gain.linearRampToValueAtTime(0.5, now + plan.windowSec * 0.8);
        fromNodes.delaySend.gain.linearRampToValueAtTime(0, now + plan.windowSec + 1.2);
      } else if (plan.effect === "channel-eq-work") {
        // Three-Band Sweep: a real DJ working all three channel-EQ bands
        // across one handoff, not just one moving cutoff. Highs roll off
        // early (a continuous ramp — "roll off" implies gradual); mids swap
        // at the midpoint and bass hands off near the end, both snapped in
        // eq-kill's own two-step idiom (a DJ's hand flipping a band, not a
        // fade) rather than ramped.
        const W = plan.windowSec;
        fromNodes.eqHigh.gain.cancelScheduledValues(now);
        fromNodes.eqHigh.gain.setValueAtTime(0, now);
        fromNodes.eqHigh.gain.linearRampToValueAtTime(-15, now + W * 0.35);

        // Mid swap at the midpoint: the incoming deck starts this effect
        // with its mids already scooped ("making room"), then both decks'
        // mids snap to their final state together.
        toNodes.eqMid.gain.cancelScheduledValues(now);
        toNodes.eqMid.gain.setValueAtTime(-6, now);
        fromNodes.eqMid.gain.cancelScheduledValues(now);
        fromNodes.eqMid.gain.setValueAtTime(0, now + W * 0.5);
        fromNodes.eqMid.gain.setValueAtTime(-10, now + W * 0.5 + 0.02);
        toNodes.eqMid.gain.setValueAtTime(-6, now + W * 0.5);
        toNodes.eqMid.gain.setValueAtTime(0, now + W * 0.5 + 0.02);

        // Bass handoff, snapped, near the end — only one deck's bass plays
        // at a time for the whole handoff, not just at the snap itself.
        toNodes.lowShelf.gain.cancelScheduledValues(now);
        toNodes.lowShelf.gain.setValueAtTime(-30, now);
        fromNodes.lowShelf.gain.cancelScheduledValues(now);
        fromNodes.lowShelf.gain.setValueAtTime(0, now + W * 0.85);
        fromNodes.lowShelf.gain.setValueAtTime(-30, now + W * 0.85 + 0.02);
        toNodes.lowShelf.gain.setValueAtTime(-30, now + W * 0.85);
        toNodes.lowShelf.gain.setValueAtTime(0, now + W * 0.85 + 0.02);
      }
      // "brake" and "stutter-gate" are expressed entirely through the main
      // gain curves chosen in startTransition(); "riser" and "tag-sample"
      // are independent synthesized layers added there too. None of the
      // four need anything here.
    }

    /** Synthesizes a classic EDM riser: a filtered noise sweep that builds in pitch and volume under the outgoing track's tail, then cuts out just past the drop. Needs no bundled audio asset — it's generated on the fly. */
    function startRiserLayer(ctx: AudioContext, windowSec: number): OverlayNodes | null {
      const masterGain = masterGainRef.current;
      if (!masterGain) return null;
      const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * windowSec));
      const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < sampleCount; i++) data[i] = Math.random() * 2 - 1;

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      const gain = ctx.createGain();

      source.connect(filter);
      filter.connect(gain);
      gain.connect(masterGain);

      const now = ctx.currentTime;
      filter.frequency.setValueAtTime(150, now);
      filter.frequency.exponentialRampToValueAtTime(9000, now + windowSec);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.55, now + windowSec * 0.92);
      gain.gain.linearRampToValueAtTime(0, now + windowSec + 0.15);

      source.start(now);
      source.stop(now + windowSec + 0.2);

      return { source, filter, gain };
    }

    /** Synthesizes a short horn/siren stab right at the transition point — standing in for a vocal tag or air-horn sample, since we have no bundled audio asset to drop in. A detuned oscillator pair (via the noise buffer's playbackRate trick) sweeping upward gives a brassy "stab" character without needing a WaveShaper. */
    function startTagSampleStab(ctx: AudioContext, windowSec: number): OverlayNodes | null {
      const masterGain = masterGainRef.current;
      if (!masterGain) return null;
      const stabSec = Math.min(0.9, Math.max(0.3, windowSec));
      const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * stabSec));
      const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      // A sawtooth-ish tone (not noise) reads as a horn/siren stab rather than a riser's airy sweep.
      const startHz = 220;
      const endHz = 660;
      let phase = 0;
      for (let i = 0; i < sampleCount; i++) {
        const t = i / ctx.sampleRate;
        const hz = startHz + (endHz - startHz) * (t / stabSec);
        phase += hz / ctx.sampleRate;
        phase -= Math.floor(phase);
        data[i] = 2 * phase - 1; // sawtooth
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 900;
      filter.Q.value = 1.2;
      const gain = ctx.createGain();

      source.connect(filter);
      filter.connect(gain);
      gain.connect(masterGain);

      const now = ctx.currentTime;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.5, now + stabSec * 0.15);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + stabSec);

      source.start(now);
      source.stop(now + stabSec + 0.05);

      return { source, filter, gain };
    }

    /** Synthesizes a "chirp" tone for Scratch Transition/Transform Chop — a rapidly wobbling sawtooth standing in for the classic turntablist scratch sound, layered on top of the stutter-gate alternation applied to the actual decks. Real scratching is a physical gesture we can't replicate (and often uses a dedicated scratch record, not the track's own audio), so this approximates the *sound signature* rather than the technique. */
    function startScratchChirpLayer(ctx: AudioContext, windowSec: number): OverlayNodes | null {
      const masterGain = masterGainRef.current;
      if (!masterGain) return null;
      const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * windowSec));
      const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      const carrierHz = 350;
      const modHz = 9; // wobble rate — the pulse that reads as a "chirp"
      let phase = 0;
      for (let i = 0; i < sampleCount; i++) {
        const t = i / ctx.sampleRate;
        const wobble = Math.sin(2 * Math.PI * modHz * t);
        const instHz = carrierHz + wobble * 220;
        phase += instHz / ctx.sampleRate;
        phase -= Math.floor(phase);
        data[i] = 2 * phase - 1; // sawtooth for a scratchier timbre than a pure tone
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 500;
      filter.Q.value = 0.8;
      const gain = ctx.createGain();

      source.connect(filter);
      filter.connect(gain);
      gain.connect(masterGain);

      const now = ctx.currentTime;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.35, now + Math.min(0.15, windowSec * 0.2));
      gain.gain.setValueAtTime(0.35, now + windowSec * 0.8);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + windowSec);

      source.start(now);
      source.stop(now + windowSec + 0.05);

      return { source, filter, gain };
    }

    /** Plays a real, already-decoded isolated vocal stem over the outgoing track for the "vocal-layering" transition's window — a genuine audio layer, not a synthesized stand-in like the three helpers above. Fully faded out (and self-stopped) before the window ends, so it never overlaps the real incoming track's own vocals once the handoff completes. entryOffsetSec is the same offset the real incoming <audio> element is seeked to (plan.incomingEntryOffsetSec) — same file's timeline, so this is phase-exact rather than a beat-grid approximation. */
    function startVocalLayer(ctx: AudioContext, windowSec: number, buffer: AudioBuffer, entryOffsetSec: number): OverlayNodes | null {
      const masterGain = masterGainRef.current;
      if (!masterGain) return null;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "highpass";
      filter.frequency.value = 120; // gentle declutter of any low-end bleed in the isolated stem — headroom for the outgoing track's own bass, not a real EQ move
      const gain = ctx.createGain();
      const analyser = ctx.createAnalyser();

      source.connect(filter);
      filter.connect(gain);
      gain.connect(masterGain);
      gain.connect(analyser);

      const now = ctx.currentTime;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.8, now + windowSec * 0.15);
      gain.gain.setValueAtTime(0.8, now + windowSec * 0.75);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + windowSec); // fully faded before the real incoming track's own vocals take over at handoff — never double-voiced

      const safeOffset = Math.max(0, Math.min(entryOffsetSec, Math.max(0, buffer.duration - 0.05)));
      source.start(now, safeOffset);
      source.stop(now + windowSec + 0.05);

      return { source, filter, gain, analyser };
    }

    /** Mirrors "is any AI-picked transition FX audible right now" into the store flag the indicator reads. */
    function syncFxPlaying() {
      let audible = false;
      fxLiveRef.current.forEach((live) => {
        if (live.audible) audible = true;
      });
      useStore.getState().setFxPlaying(audible);
    }

    /** Forgets every live FX (and its pending "audible" timer) — effect teardown; their sources are stopped by the overlay cleanup. */
    function clearFxLive() {
      fxLiveRef.current.forEach((live) => {
        if (live.timer != null) clearTimeout(live.timer);
      });
      fxLiveRef.current.clear();
    }

    /** Registers a playing FX so the FX slider can rescale it live and the "FX Playing" indicator reflects it: the indicator lights once it is audible (`delaySec` after now), not when it was scheduled, and clears when the source ends. */
    function trackLiveFx(source: AudioBufferSourceNode, gain: GainNode, base: number, delaySec: number, halloween = false) {
      const live: LiveFx = { gain, base, audible: false, timer: null, source, halloween, fading: false };
      fxLiveRef.current.add(live);
      live.timer = setTimeout(() => {
        live.timer = null;
        if (!fxLiveRef.current.has(live)) return;
        live.audible = true;
        syncFxPlaying();
      }, delaySec * 1000);
      source.addEventListener("ended", () => {
        if (live.timer != null) clearTimeout(live.timer);
        fxLiveRef.current.delete(live);
        syncFxPlaying();
      });
      return live;
    }

    /** Stops tracking a live FX that is being faded out: the FX slider must not snap its gain back mid-fade. */
    function untrackLiveFx(live: LiveFx) {
      if (live.timer != null) clearTimeout(live.timer);
      live.timer = null;
      fxLiveRef.current.delete(live);
      syncFxPlaying();
    }

    /** The Effects pool (lib/spookyFx.ts's effectsPool) of the sounds this playlist may use (getEligibleFX: Halloween ones only in Spooky Music, never elsewhere), minus any file that failed to load this session — memoized so the 500ms tick doesn't re-filter it. */
    function effectsPoolNow(): FxSound[] {
      const lined = spookyFxRef.current;
      const { fxLibrary: library, activePlaylistTheme } = useStore.getState();
      const spooky = activePlaylistTheme === "spooky";
      const memo = lined.poolMemo;
      if (memo && memo.library === library && memo.spooky === spooky && memo.failedCount === lined.failed.size) return memo.pool;
      const pool = effectsPool(getEligibleFX(library, spooky)).filter((fx) => !lined.failed.has(fx.id));
      lined.poolMemo = { library, spooky, failedCount: lined.failed.size, pool };
      return pool;
    }

    /** Fades out and stops every Halloween sound that is playing (the one-shot effect layer and any transition FX overlay): the active playlist is no longer Spooky Music. */
    function fadeOutHalloweenFx(fadeSec = HALLOWEEN_STOP_FADE_SEC) {
      if (fxLayerRef.current?.live.halloween) stopFxLayer(fadeSec);
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      fxLiveRef.current.forEach((live) => {
        if (!live.halloween || live.fading) return;
        live.fading = true;
        const now = ctx.currentTime;
        try {
          live.gain.gain.cancelScheduledValues(now);
          live.gain.gain.setValueAtTime(live.gain.gain.value, now);
          live.gain.gain.linearRampToValueAtTime(0, now + fadeSec);
          live.source.stop(now + fadeSec + 0.02);
        } catch {
          // already stopped — harmless
        }
      });
    }

    /** An effect file that won't fetch/decode: never picked again this session, and not left lined up. */
    function markSpookyFxFailed(fx: FxSound) {
      const lined = spookyFxRef.current;
      lined.failed.add(fx.id);
      if (lined.next?.id === fx.id) lined.next = null;
    }

    /** Fetches + decodes an effect file. An in-flight decode is shared (a press that lands while the pre-decode is still running reuses it instead of fetching twice), and only the last few buffers are kept — decoded PCM is large, so "every file ever played" would grow without bound. */
    function decodeSpookyFx(ctx: AudioContext, url: string): Promise<AudioBuffer> {
      const cache = spookyBuffersRef.current;
      const existing = cache.get(url);
      if (existing) return existing;
      const decoding = fetch(url)
        .then((res) => {
          if (!res.ok) throw new Error(`FX fetch failed (${res.status})`);
          return res.arrayBuffer();
        })
        .then((bytes) => ctx.decodeAudioData(bytes));
      cache.set(url, decoding);
      decoding.catch(() => {
        if (cache.peek(url) === decoding) cache.delete(url);
      });
      return decoding;
    }

    /** Picks — and starts decoding in the background — the effect the next button press or DJ moment will play, so it lands without decode lag. Re-picks if the library changed and the lined-up one is gone. */
    function prefetchSpookyFx() {
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      const lined = spookyFxRef.current;
      const pool = effectsPoolNow();
      if (lined.next && pool.some((fx) => fx.id === lined.next?.id)) return;
      const fx = pickRandomFx(pool, lined.lastFxId);
      lined.next = fx;
      if (fx) decodeSpookyFx(ctx, fx.sourceUrl).catch(() => markSpookyFxFailed(fx));
    }

    /** Records that an effect just sounded — from the button, the DJ or the Word Play transition effect — so the DJ's own cooldown counts it and it doesn't pile another on straight after. */
    function markSpookyFxPlayed() {
      const track = useStore.getState().currentTrack;
      const el = deckEl(activeDeckRef.current);
      if (!track || !el) return;
      const lined = spookyFxRef.current;
      if (lined.trackId !== track.id) {
        lined.trackId = track.id;
        lined.state = { lastPlayedSec: null, lastRollSec: null };
      }
      lined.state = { ...lined.state, lastPlayedSec: el.currentTime };
    }

    /** After a play: in Spooky Music (where the DJ may fire one any moment) decode the next one ahead of time; in other playlists only a button press plays one, so skip it rather than hold ~11 MB buffers for a press that may never come. */
    function lineUpNextFx() {
      if (useStore.getState().activePlaylistTheme === "spooky") prefetchSpookyFx();
      else spookyFxRef.current.next = null;
    }

    /** Plays a random sound from the Effects category (lib/spookyFx.ts's effectsPool) through the master graph, scaled by the FX slider. "no-audio": the audio graph isn't up; "no-fx": nothing eligible; "failed": the file wouldn't load (and is skipped from now on). Used by the player-bar FX button (any playlist), the DJ's random moments in Spooky Music, and Spooky Music's replacement for the spoken Word Play transition effect. */
    async function playRandomFx(): Promise<"played" | "no-audio" | "no-fx" | "failed" | "cancelled"> {
      const ctx = audioCtxRef.current;
      if (!ctx || !masterGainRef.current) return "no-audio";
      prefetchSpookyFx();
      const lined = spookyFxRef.current;
      const fx = lined.next;
      if (!fx) return "no-fx";
      lined.next = null;
      const previousFxId = lined.lastFxId;
      lined.lastFxId = fx.id;
      const result = await startFxSound(fx);
      if (result === "failed") {
        // A file that won't load never "played": keep the no-repeat rule pointed at the last real one, and line up a replacement.
        lined.lastFxId = previousFxId;
        markSpookyFxFailed(fx);
        lineUpNextFx();
      } else if (result === "played") {
        markSpookyFxPlayed();
        lineUpNextFx();
      } else {
        lined.lastFxId = previousFxId; // cancelled / no audio: it never sounded
      }
      return result;
    }

    /** Plays one specific Effects sound (Auto FX's assigned peak/valley effect) on the FX layer. A sound that is gone from the library, or no longer an eligible Effects sound, is skipped. */
    async function playFxById(id: string): Promise<"played" | "no-audio" | "no-fx" | "failed" | "cancelled"> {
      const fx = effectsPoolNow().find((f) => f.id === id);
      if (!fx) return "no-fx";
      const result = await startFxSound(fx);
      if (result === "failed") markSpookyFxFailed(fx);
      else if (result === "played") markSpookyFxPlayed();
      return result;
    }

    /** The one FX layer: decodes `fx`, fades out whatever the layer is playing (0.2 s) and then starts it, through the master graph scaled by the FX slider. "cancelled" = the button was pressed again while it was still decoding. */
    async function startFxSound(
      fx: FxSound,
      opts: { atCtx?: number; rate?: number } = {}
    ): Promise<"played" | "no-audio" | "failed" | "cancelled"> {
      const ctx = audioCtxRef.current;
      const masterGain = masterGainRef.current;
      if (!ctx || !masterGain) return "no-audio";
      const begun = beginFxRequest(fxLoadRef.current);
      fxLoadRef.current = begun.state;
      useStore.getState().setFxLayerActive(true);
      let buffer: AudioBuffer | null = null;
      try {
        buffer = await decodeSpookyFx(ctx, fx.sourceUrl);
      } catch {
        // decode failed: handled below, once we know whether this request is still the live one
      }
      const finished = finishFxRequest(fxLoadRef.current, begun.token, buffer != null, fxLayerRef.current != null);
      fxLoadRef.current = finished.state;
      // The playlist may have changed while it decoded: a sound the active playlist may not use never starts.
      if (isHalloweenFx(fx) !== (useStore.getState().activePlaylistTheme === "spooky")) {
        if (!fxLayerRef.current) useStore.getState().setFxLayerActive(false);
        return "cancelled";
      }
      if (finished.outcome === "cancelled" || !buffer) {
        if (finished.outcome === "failed" && !fxLayerRef.current) useStore.getState().setFxLayerActive(false);
        return finished.outcome === "cancelled" ? "cancelled" : "failed";
      }
      if (audioCtxRef.current !== ctx) {
        useStore.getState().setFxLayerActive(false);
        return "no-audio"; // torn down while decoding
      }
      // A planned effect whose file took too long to decode would now start off its bar line: drop it instead.
      if (opts.atCtx != null && ctx.currentTime > opts.atCtx + FX_LATE_TOLERANCE_SEC) {
        if (!fxLayerRef.current) useStore.getState().setFxLayerActive(false);
        return "cancelled";
      }
      // Only one FX at a time: fade the current one out first, then start this one as that fade ends.
      const replacing = finished.outcome === "replace";
      if (replacing) stopFxLayer(FX_STOP_FADE_SEC);
      // A planned effect brings its own start time on the audio clock (so it lands on a beat) and its own speed (its tempo matched to the song's).
      const startAt = opts.atCtx != null ? Math.max(ctx.currentTime, opts.atCtx) : ctx.currentTime + (replacing ? FX_STOP_FADE_SEC : 0);
      const delaySec = Math.max(0, startAt - ctx.currentTime);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      if (opts.rate != null && opts.rate > 0 && Math.abs(opts.rate - 1) > 1e-4) source.playbackRate.value = opts.rate;
      const gain = ctx.createGain();
      source.connect(gain);
      gain.connect(masterGain);
      gain.gain.value = scaledFxGain(SPOOKY_FX_BASE_GAIN, useStore.getState().fxLevel);
      const live = trackLiveFx(source, gain, SPOOKY_FX_BASE_GAIN, delaySec, isHalloweenFx(fx));
      const layer = { source, gain, live };
      fxLayerRef.current = layer;
      useStore.getState().setFxLayerActive(true);
      spookyFxSourcesRef.current.add(source);
      source.addEventListener("ended", () => {
        spookyFxSourcesRef.current.delete(source);
        if (fxLayerRef.current === layer) {
          fxLayerRef.current = null;
          useStore.getState().setFxLayerActive(false);
        }
        try {
          source.disconnect();
          gain.disconnect();
        } catch {
          // already disconnected — harmless
        }
      });
      source.start(startAt);
      return "played";
    }

    /** Fades the FX layer's sound out (default 0.2 s) and frees the layer; with no sound playing it just clears the button state. */
    function stopFxLayer(fadeSec = FX_STOP_FADE_SEC) {
      const layer = fxLayerRef.current;
      fxLayerRef.current = null;
      useStore.getState().setFxLayerActive(false);
      if (!layer) return;
      untrackLiveFx(layer.live);
      const ctx = audioCtxRef.current;
      try {
        if (!ctx || fadeSec <= 0) {
          layer.source.stop();
          return;
        }
        const now = ctx.currentTime;
        layer.gain.gain.cancelScheduledValues(now);
        layer.gain.gain.setValueAtTime(layer.gain.gain.value, now);
        layer.gain.gain.linearRampToValueAtTime(0, now + fadeSec);
        layer.source.stop(now + fadeSec + 0.02);
      } catch {
        // already stopped — harmless
      }
    }

    /** Called every tick: when Auto FX is on and playback has just entered an energy peak or valley of the current track (lib/autoFx.ts), plays the effect chosen for it. Tracks the zone silently otherwise (and during transitions), so nothing fires late. */
    function tryAutoFx() {
      if (!TRANSITION_FX_ENABLED) return; // Song Sync Mode: only the music
      const state = useStore.getState();
      const track = state.currentTrack;
      const activeEl = deckEl(activeDeckRef.current);
      if (!track || !activeEl || activeEl.paused) return;
      const memo = autoFxRef.current;
      const peaks = getAnalysis(track.id).waveformPeaks;
      if (memo.peaks !== peaks) {
        memo.peaks = peaks;
        memo.profile = energyProfileFromPeaks(peaks);
      }
      const busy =
        transitionRef.current ||
        mashupRef.current ||
        loopRef.current ||
        backspinRef.current ||
        tempoRampRef.current ||
        songSyncRef.current ||
        songSyncStartingRef.current;
      const decision = decideAutoFx({
        enabled: state.autoFx.enabled && !busy,
        trackId: track.id,
        profile: memo.profile,
        currentTimeSec: activeEl.currentTime,
        durationSec: track.durationSec,
        state: memo.state,
      });
      memo.state = decision.state;
      if (!decision.fire) return;
      if (fxLayerRef.current || fxLoadRef.current.loading) return; // never talk over an effect the user (or the DJ) already has playing
      // A saved choice whose sound is gone (or no longer an Effects sound) means "random", the same as the dropdown shows.
      const choice = effectiveAutoFxChoice(decision.fire === "peak" ? state.autoFx.peakFx : state.autoFx.valleyFx, effectsPoolNow());
      if (choice === "none") return;
      void (choice === "random" ? playRandomFx() : playFxById(choice));
    }

    /** Stops every random effect that is still sounding and drops the lined-up pick and cached buffers — effect teardown. */
    function stopSpookyFx() {
      spookyFxSourcesRef.current.forEach((source) => {
        try {
          source.stop();
        } catch {
          // already stopped — harmless
        }
      });
      spookyFxSourcesRef.current.clear();
      spookyFxRef.current.next = null;
      spookyBuffersRef.current.clear();
      fxLoadRef.current = resetFxLoad(fxLoadRef.current);
      fxLayerRef.current = null;
      useStore.getState().setFxLayerActive(false);
    }

    /** Plays a user-uploaded FX sound (lib/ai-fx.ts's AI pick) as a one-shot overlay during a transition's crossfade — a real audio file, not a synthesized stand-in. startOffsetSec delays it relative to the crossfade's own start (Claude's call on when it should land within the window), clamped to windowSec — ai-fx.ts already caps it to a generous absolute ceiling, but only this call site knows the real (usually much shorter) window a stale/hallucinated value could otherwise schedule the FX well past, firing as a surprise sound disconnected from the transition it was picked for. volumeMultiplier is already capped by the caller (store.ts mirrors ai-fx.ts's MAX_FX_VOLUME_MULTIPLIER), capped again here as a last line of defense since it crossed a client request/response round trip. Plays to the buffer's own natural end (an explicit, bounded stop() — not just relying on the source's own implicit end-of-buffer stop — matching the sibling overlays above) — most FX are short one-shots that finish well inside the crossfade window on their own. */
    function startFxOverlayLayer(
      ctx: AudioContext,
      buffer: AudioBuffer,
      startOffsetSec: number,
      volumeMultiplier: number,
      windowSec: number,
      halloween = false
    ): OverlayNodes | null {
      const masterGain = masterGainRef.current;
      if (!masterGain) return null;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "allpass"; // no EQ shaping — OverlayNodes' shape just always includes a filter node in the chain
      const gain = ctx.createGain();

      source.connect(filter);
      filter.connect(gain);
      gain.connect(masterGain);

      const safeVolume = Math.min(Math.max(volumeMultiplier, 0), MAX_FX_VOLUME_MULTIPLIER);
      const now = ctx.currentTime;
      const delaySec = Math.min(Math.max(0, startOffsetSec), Math.max(0, windowSec));
      // The AI's (capped) multiplier, scaled by the "FX" slider — remembered
      // unscaled so moving the slider mid-sound re-scales it live.
      gain.gain.setValueAtTime(scaledFxGain(safeVolume, useStore.getState().fxLevel), now + delaySec);
      trackLiveFx(source, gain, safeVolume, delaySec, halloween);

      source.start(now + delaySec);
      source.stop(now + delaySec + buffer.duration + 0.05);

      return { source, filter, gain };
    }

    /**
     * Reverse Tail transition overlay: reverses the outgoing deck's own
     * last windowSec of audio (up to fromEl's current playhead) and plays
     * it through a one-shot buffer voice while fromEl is paused for the
     * rest of the transition window — a real "rewind" gesture, not a gain
     * trick. Unlike the other overlay layers (riser/tag-sample/vocal-layer,
     * which all play ON TOP of the outgoing deck's still-forward-playing
     * audio), this one REPLACES it, since hearing both at once would be
     * incoherent. Pausing fromEl here is safe: completeTransition already
     * unconditionally pauses/resets the outgoing deck at handoff, and
     * cancelTransition's own "reverse-out" branch resumes it if the
     * transition is cut short instead.
     */
    function startReverseTailLayer(
      ctx: AudioContext,
      windowSec: number,
      buffer: AudioBuffer,
      fromEl: HTMLAudioElement
    ): OverlayNodes | null {
      const masterGain = masterGainRef.current;
      if (!masterGain) return null;
      const entryTrackTimeSec = fromEl.currentTime;
      const sliceStartSec = Math.max(0, entryTrackTimeSec - windowSec);
      const sliceDurSec = entryTrackTimeSec - sliceStartSec;
      if (sliceDurSec < 0.2) return null; // too close to the top of the file for a meaningful reverse

      const sampleRate = buffer.sampleRate;
      const startSample = Math.floor(sliceStartSec * sampleRate);
      const endSample = Math.floor(entryTrackTimeSec * sampleRate);
      const length = endSample - startSample;
      const reversedBuffer = ctx.createBuffer(buffer.numberOfChannels, length, sampleRate);
      for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
        const src = buffer.getChannelData(ch).subarray(startSample, endSample);
        reversedBuffer.copyToChannel(reverseSamples(src), ch);
      }

      const source = ctx.createBufferSource();
      source.buffer = reversedBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "allpass"; // neutral passthrough — this effect is about the reversed audio itself, not tone-shaping
      const gain = ctx.createGain();

      source.connect(filter);
      filter.connect(gain);
      gain.connect(masterGain);

      const now = ctx.currentTime;
      const fadeSec = Math.min(0.05, sliceDurSec / 4);
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(1, now + fadeSec);
      gain.gain.setValueAtTime(1, now + sliceDurSec - fadeSec);
      gain.gain.linearRampToValueAtTime(0, now + sliceDurSec);

      fromEl.pause();
      source.start(now);
      source.stop(now + sliceDurSec + 0.05);

      return { source, filter, gain };
    }

    /**
     * Puts a song on the incoming deck. If preloadNextTrack already loaded exactly this song on exactly this deck, the deck is left alone (setting `src` again would start
     * the download over and throw the preload away); otherwise it is loaded now, as before.
     */
    function attachIncomingSource(el: HTMLAudioElement, deckId: DeckId, track: { id: string; sourceUrl: string }) {
      const url = playUrl(track);
      const pre = preloadedRef.current;
      const preloaded = pre !== null && pre.deckId === deckId && pre.trackId === track.id && pre.url === url && el.getAttribute("src") === url;
      if (!preloaded) el.src = url;
      preloadedRef.current = null;
      incomingHoldSinceRef.current = null;
      loadedTrackId.current[deckId] = track.id;
    }

    /**
     * Loads the next song into the idle deck while the playing one is in its last minute and a half, silent and paused. The transition then starts with it already
     * downloaded and seekable, instead of fetching it while the fade runs (a late start, a dip, a stumble or a jump a moment after the transition began).
     */
    function preloadNextTrack() {
      if (
        transitionRef.current || mashupRef.current || mashupStartingRef.current || songSyncRef.current || songSyncStartingRef.current || tempoRampRef.current ||
        tempoRampStartingRef.current || loopRef.current || backspinRef.current || reverseRef.current || vocalMashupPrepRef.current
      ) return;
      const state = useStore.getState();
      const track = state.currentTrack;
      const nextTrack = state.queue[0];
      const activeId = activeDeckRef.current;
      const idleId: DeckId = activeId === "A" ? "B" : "A";
      const idleEl = deckEl(idleId);
      const nextIsPreloadable = !!track && !!nextTrack && track.source === "local" && nextTrack.source === "local" && nextTrack.id !== track.id;
      // The queue changed under a preload (the song was removed, or the next one is not a local file): drop what is loaded rather than keep it buffered for nothing.
      if (preloadedRef.current && idleEl && (!nextIsPreloadable || nextTrack?.id !== preloadedRef.current.trackId)) {
        idleEl.pause();
        idleEl.removeAttribute("src");
        idleEl.load();
        preloadedRef.current = null;
        incomingHoldSinceRef.current = null;
      }
      if (!state.isPlaying || !track || !nextTrack || !nextIsPreloadable) return;
      const activeEl = deckEl(activeId);
      if (!activeEl || !idleEl || !Number.isFinite(activeEl.duration) || activeEl.duration <= 0) return;
      const insertNeedsIt = insertRef.current?.pair === `${track.id}>${nextTrack.id}` && (insertRef.current.status === "preparing" || insertRef.current.status === "ready");
      if (!insertNeedsIt && !shouldPreloadNext(activeEl.duration - activeEl.currentTime, activeEl.currentTime)) return;
      const url = playUrl(nextTrack);
      const pre = preloadedRef.current;
      if (pre && pre.deckId === idleId && pre.trackId === nextTrack.id && pre.url === url && idleEl.getAttribute("src") === url) return;
      idleEl.pause();
      idleEl.src = url;
      idleEl.load();
      preloadedRef.current = { deckId: idleId, trackId: nextTrack.id, url };
      incomingHoldSinceRef.current = null;
    }

    /** What the incoming deck looks like right now for the preloaded song (null when the preloaded song is not the one about to be played, or is not on the deck). */
    function incomingStateFor(nextTrack: { id: string }, entryOffsetSec: number): { el: HTMLAudioElement; state: IncomingState } | null {
      const pre = preloadedRef.current;
      const toDeckId: DeckId = activeDeckRef.current === "A" ? "B" : "A";
      const toEl = deckEl(toDeckId);
      if (!pre || pre.trackId !== nextTrack.id || pre.deckId !== toDeckId || !toEl || toEl.getAttribute("src") !== pre.url) return null;
      const buffered: { start: number; end: number }[] = [];
      for (let i = 0; i < toEl.buffered.length; i++) buffered.push({ start: toEl.buffered.start(i), end: toEl.buffered.end(i) });
      return { el: toEl, state: { readyState: toEl.readyState, networkState: toEl.networkState, buffered, durationSec: toEl.duration, entryOffsetSec } };
    }

    /**
     * True when the preloaded incoming song is being fetched but is not yet ready to start from its entry point. A start at the playing song's natural end begins earlier
     * by NATURAL_END_HOLD_LEAD_SEC in that case, so there is room to wait (at the usual moment there is none).
     */
    function incomingPending(nextTrack: { id: string }, entryOffsetSec: number): boolean {
      const inc = incomingStateFor(nextTrack, entryOffsetSec);
      return !!inc && !incomingIsReady(inc.state) && incomingIsLoading(inc.state);
    }

    /**
     * True when an automatic transition should wait a moment longer: the preloaded incoming song is being fetched but is not ready to start from its entry point, and there is
     * still room to wait. If the entry point is not buffered the deck is moved there now, so the browser fetches it there instead of at the transition's start.
     */
    function holdForIncoming(nextTrack: { id: string }, windowSec: number, remainingSec: number, entryOffsetSec: number, maxHoldMs: number = MAX_INCOMING_HOLD_MS): boolean {
      const inc = incomingStateFor(nextTrack, entryOffsetSec);
      if (!inc) {
        incomingHoldSinceRef.current = null;
        return false;
      }
      const ready = incomingIsReady(inc.state);
      if (ready) {
        incomingHoldSinceRef.current = null;
        return false;
      }
      if (needsEntrySeek(inc.state, inc.el.currentTime)) {
        try {
          inc.el.currentTime = entryOffsetSec;
        } catch {
          /* the deck is not seekable yet: the next tick tries again */
        }
      }
      const now = performance.now();
      if (incomingHoldSinceRef.current == null) incomingHoldSinceRef.current = now;
      return shouldHoldForIncoming({ ready, loading: incomingIsLoading(inc.state), remainingSec, windowSec, heldMs: now - incomingHoldSinceRef.current, maxHoldMs });
    }

    function startTransition(nextTrack: LocalTrack, plan: TransitionPlan) {
      if (transitionRef.current) return;
      const ctx = audioCtxRef.current;
      const fromDeckId = activeDeckRef.current;
      const toDeckId: DeckId = fromDeckId === "A" ? "B" : "A";
      const fromEl = deckEl(fromDeckId);
      const toEl = deckEl(toDeckId);
      const fromNodes = deckNodesRef.current[fromDeckId];
      const toNodes = deckNodesRef.current[toDeckId];
      if (!ctx || !fromEl || !toEl || !fromNodes || !toNodes) return;

      useStore.getState().pushRecentTransition(plan.transitionId);
      // One-shot: a manual pick or reroll only applies to this upcoming mix —
      // Auto-DJ resumes normal automatic variety for the next one unless the
      // user sets a new override.
      useStore.getState().setForcedTransitionId(null);
      useStore.getState().clearRerolledTransitionIds();

      // A brake/spinback dies to a full stop, and a spin-up starts from
      // one, dropping the next track in fresh at its own native tempo —
      // no tempo-matching either way, since the whole point is a clean
      // break, not a blend. A Tempo Ramp deliberately attempts a
      // tempo-ratio adjustment even outside the normal tempoSync range,
      // since bridging that gap gradually is the point.
      const startsTempoSynced =
        plan.effect !== "brake" &&
        plan.effect !== "spin-up" &&
        (plan.tempoSync || plan.category === "tempo-ramp");

      attachIncomingSource(toEl, toDeckId, nextTrack);
      toEl.currentTime = plan.incomingEntryOffsetSec;
      toEl.playbackRate = plan.effect === "spin-up" ? SPIN_UP_MIN_RATE : startsTempoSynced ? plan.tempoRatioStart : 1;
      toNodes.gain.gain.setValueAtTime(0, ctx.currentTime);
      toEl.play().catch(() => {});

      const now = ctx.currentTime;
      const { outCurve, inCurve } =
        plan.effect === "brake"
          ? brakeGainCurves()
          : plan.effect === "spin-up"
            ? spinUpGainCurves()
            : plan.effect === "stutter-gate" || plan.effect === "scratch-chirp"
              ? stutterGateCurves()
              : plan.handOver === "quick-out"
                ? quickOutCurves() // a plain overlap, held to two bars by the plan: the first song goes out before the second is full
                : equalPowerCurves();
      fromNodes.gain.gain.cancelScheduledValues(now);
      toNodes.gain.gain.cancelScheduledValues(now);
      fromNodes.gain.gain.setValueCurveAtTime(outCurve, now, plan.windowSec);
      toNodes.gain.gain.setValueCurveAtTime(inCurve, now, plan.windowSec);
      applyTransitionEffect(plan, fromDeckId, toDeckId);
      const overlayNodes =
        TRANSITION_FX_ENABLED && plan.effect === "riser"
          ? startRiserLayer(ctx, plan.windowSec)
          : TRANSITION_FX_ENABLED && plan.effect === "tag-sample"
            ? startTagSampleStab(ctx, plan.windowSec)
            : TRANSITION_FX_ENABLED && plan.effect === "scratch-chirp"
              ? startScratchChirpLayer(ctx, plan.windowSec)
              : plan.effect === "vocal-layer"
                ? (() => {
                    const url = useStore.getState().stemAvailability[nextTrack.id];
                    const buf = url ? mashupBufferCacheRef.current.get(url) : null;
                    // Not decoded yet (or stems weren't actually ready) —
                    // graceful degradation: the transition still plays out
                    // as the plain equal-power blend already scheduled above.
                    return buf ? startVocalLayer(ctx, plan.windowSec, buf, plan.incomingEntryOffsetSec) : null;
                  })()
                : plan.effect === "reverse-out"
                  ? (() => {
                      const fromTrack = useStore.getState().currentTrack;
                      const url = fromTrack?.source === "local" ? fromTrack.sourceUrl : null;
                      const buf = url ? mashupBufferCacheRef.current.get(url) : null;
                      // Not decoded yet — graceful degradation: the transition
                      // still plays out as the plain equal-power blend already
                      // scheduled above, fromEl keeps playing forward normally.
                      return buf ? startReverseTailLayer(ctx, plan.windowSec, buf, fromEl) : null;
                    })()
                  : null;

      // Independent of the mix-engine's own effect overlay above: an
      // AI-matched user-uploaded FX sound (lib/ai-fx.ts) can play alongside
      // ANY transition effect, not just a specific one. Graceful degradation
      // matches the vocal-layer/reverse-out pattern — if no pick resolved
      // yet, or its buffer hasn't finished decoding, the transition simply
      // has no FX layer.
      const fxOverlayNodes = (() => {
        if (!TRANSITION_FX_ENABLED) return null; // Song Sync Mode: only the music
        const { aiFxPickId, aiFxPickStartOffsetSec, aiFxPickVolumeMultiplier, fxLibrary, activePlaylistTheme } = useStore.getState();
        if (!aiFxPickId) return null;
        // Re-checked at the moment it would sound: the playlist may have changed since the pick was made.
        const fx = getEligibleFX(fxLibrary, activePlaylistTheme === "spooky").find((f) => f.id === aiFxPickId);
        const buf = fx ? mashupBufferCacheRef.current.get(fx.sourceUrl) : null;
        return fx && buf
          ? startFxOverlayLayer(ctx, buf, aiFxPickStartOffsetSec ?? 0, aiFxPickVolumeMultiplier ?? 0.5, plan.windowSec, isHalloweenFx(fx))
          : null;
      })();

      if (TRANSITION_FX_ENABLED && plan.effect === "word-play") {
        // Fire-and-forget: SpeechSynthesis doesn't route through this
        // component's Web Audio graph, so it can't be volume-matched or
        // ducked under the music — it just speaks over whatever's playing.
        // Spooky Music swaps the spoken phrase for a random Effects-category
        // sound (any tags), same as the player bar's button; with no Effects
        // sounds it falls back to speech.
        if (useStore.getState().activePlaylistTheme === "spooky" && effectsPoolNow().length > 0) {
          void playRandomFx();
        } else {
          speakHypePhrase();
        }
      }
      if (plan.effect === "loop-roll") {
        // Only ever attempted on a genuinely trustworthy beat grid — a
        // stutter on a guessed/fabricated tempo would land off-beat and
        // sound broken rather than intentional. Untrustworthy data just
        // skips the loop; the transition still plays out as a plain
        // equal-power blend (the curve already chosen above).
        const fromTrackId = useStore.getState().currentTrack?.id;
        const fromAnalysis = fromTrackId ? getAnalysis(fromTrackId) : null;
        if (fromAnalysis && fromAnalysis.bpm > 0 && fromAnalysis.bpmConfidence >= MIN_TEMPO_CONFIDENCE_FOR_TRUST) {
          startBeatLoop(fromDeckId, fromAnalysis, fromEl.currentTime, BEAT_REPEAT_BARS, BEAT_REPEAT_REPEATS);
        }
      }
      if (plan.effect === "loop-hold") {
        // Holds the outgoing deck's last LOOP_HOLD_BARS bars in a real,
        // indefinite loop for the whole transition window while the
        // incoming track's intro plays underneath — same trustworthy-tempo
        // gate as loop-roll; untrustworthy data just skips it (plain blend).
        const fromTrackId = useStore.getState().currentTrack?.id;
        const fromAnalysis = fromTrackId ? getAnalysis(fromTrackId) : null;
        if (fromAnalysis && fromAnalysis.bpm > 0 && fromAnalysis.bpmConfidence >= MIN_TEMPO_CONFIDENCE_FOR_TRUST) {
          const barLenSec = (4 * 60) / fromAnalysis.bpm;
          const endSec = snapToBeatGrid(fromEl.currentTime, fromAnalysis.beatGridOffsetSec, fromAnalysis.bpm);
          const startSec = Math.max(0, endSec - LOOP_HOLD_BARS * barLenSec);
          if (endSec > startSec) startManualLoop(fromDeckId, startSec, endSec);
        }
      }

      const transition: ActiveTransition = {
        fromDeckId,
        toDeckId,
        startTime: performance.now(),
        durationMs: Math.max(1, plan.windowSec) * 1000,
        tempoSync: startsTempoSynced,
        tempoRatioStart: plan.tempoRatioStart,
        effect: plan.effect,
        category: plan.category,
        tickIntervalId: null,
        overlayNodes,
        fxOverlayNodes,
      };
      transitionRef.current = transition;
      useStore.getState().setIsTransitioning(true);
      useStore.getState().setActiveTransitionRationale(plan.rationale);
      useStore.getState().setActiveTransitionShortWhy(plan.shortWhy);

      // Gain/filter automation is native (AudioParam-scheduled) and keeps
      // running even if this JS timer is delayed. The timer's only audio
      // duties are things HTMLMediaElement.playbackRate can't do as an
      // AudioParam: the incoming deck's tempo-sync ramp, or — for a brake
      // — the outgoing deck's slow-down ramp.
      const tick = () => {
        const t = transitionRef.current;
        if (!t) return;
        const elapsed = performance.now() - t.startTime;
        const progress = Math.min(1, elapsed / t.durationMs);
        if (t.effect === "brake") {
          const fromDeckEl = deckEl(t.fromDeckId);
          if (fromDeckEl) {
            // Ease-out: decelerates hard early, crawls near the end, like a hand-braked record.
            const eased = 1 - Math.pow(1 - progress, 3);
            fromDeckEl.playbackRate = 1 - eased * (1 - BRAKE_MIN_RATE);
          }
        } else if (t.effect === "spin-up") {
          const toDeckEl = deckEl(t.toDeckId);
          if (toDeckEl) {
            // Same ease-out shape as a brake, run in reverse: catches up fast, then levels off at full speed.
            const eased = 1 - Math.pow(1 - progress, 3);
            toDeckEl.playbackRate = SPIN_UP_MIN_RATE + eased * (1 - SPIN_UP_MIN_RATE);
          }
        } else if (t.tempoSync) {
          const toDeckEl = deckEl(t.toDeckId);
          if (toDeckEl) {
            toDeckEl.playbackRate = t.tempoRatioStart + (1 - t.tempoRatioStart) * progress;
          }
        }
        // A browser that refused to start the incoming deck (a backgrounded page) is asked again each tick, so the
        // crossfade never ends on a deck that is fading in but not playing.
        if (progress < 1 && useStore.getState().isPlaying) {
          const incoming = deckEl(t.toDeckId);
          // (never an ended one: play() on an element that reached its end starts it over)
          if (incoming && incoming.paused && !incoming.ended && incoming.src) incoming.play().catch(() => {});
        }
        if (progress >= 1) {
          if (t.tickIntervalId != null) clearInterval(t.tickIntervalId);
          completeTransition(t);
        }
      };
      transition.tickIntervalId = setInterval(tick, TICK_INTERVAL_MS);
      tick();
    }

    function completeTransition(t: ActiveTransition) {
      // Safety net: a loop-roll is sized to finish within the transition
      // window on its own, but this guarantees it never outlives it (e.g.
      // rounding, or the window ending slightly early).
      if (t.effect === "loop-roll") cancelLoop();
      // Same safety net for "loop-hold" — releases the real Loop In/Out
      // that's been holding the outgoing deck's tail all window, so it
      // doesn't keep rewinding a deck that's about to go idle anyway.
      if (t.effect === "loop-hold") releaseManualLoop();
      const fromEl = deckEl(t.fromDeckId);
      if (fromEl) {
        fromEl.pause();
        fromEl.playbackRate = 1;
      }
      const toEl = deckEl(t.toDeckId);
      if (toEl) toEl.playbackRate = 1;
      resetDeckNodes(t.fromDeckId, 1);
      loadedTrackId.current[t.fromDeckId] = null;
      transitionRef.current = null;
      activeDeckRef.current = t.toDeckId;
      setActiveDeck(t.toDeckId);
      useStore.getState().setIsTransitioning(false);
      useStore.getState().setActiveTransitionRationale(null);
    useStore.getState().setActiveTransitionShortWhy(null);
      useStore.getState().next();
    }

    function getAnalysis(trackId: string): TrackAnalysis {
      return useStore.getState().trackAnalysis[trackId] ?? fallbackAnalysis();
    }

    /**
     * Local-adaptation hook: only does anything when the user actually
     * overrode this mix (a manual pick or a reroll) — in that case, compare
     * against what auto-scoring alone would have chosen and nudge category
     * weights accordingly, so a repeated override gradually shifts what
     * "auto" means for this browser instead of having to be re-applied by
     * hand every time. A no-op the vast majority of the time (no override),
     * so it never adds cost to the common case.
     */
    function applyLearningNudge(
      track: Track,
      nextTrack: Track,
      state: ReturnType<typeof useStore.getState>,
      currentTime: number | null,
      plan: TransitionPlan
    ) {
      if (!state.forcedTransitionId && state.rerolledTransitionIds.length === 0) return;
      // What auto-scoring alone would have picked: the same planning state, minus the user's pin and re-rolls.
      const autoPlan = planTransition(
        planArgsFromState(
          state,
          useDjWeights.getState().categoryWeights,
          { track, analysis: getAnalysis(track.id) },
          { track: nextTrack, analysis: getAnalysis(nextTrack.id) },
          { currentElapsedSec: currentTime, ignoreOverrides: true }
        )
      );
      if (autoPlan.category !== plan.category) {
        useDjWeights.getState().nudge(plan.category, LEARNING_NUDGE_UP);
        useDjWeights.getState().nudge(autoPlan.category, LEARNING_NUDGE_DOWN);
      }
    }

    /** Fetches and decodes a track's audio into an AudioBuffer for the mashup buffer-voice — cached by URL so a re-decode never happens twice for the same track. */
    async function decodeTrackBuffer(ctx: AudioContext, url: string): Promise<AudioBuffer> {
      const cached = mashupBufferCacheRef.current.get(url);
      if (cached) return cached;
      const res = await fetch(url);
      const arrayBuffer = await res.arrayBuffer();
      const buffer = await ctx.decodeAudioData(arrayBuffer);
      mashupBufferCacheRef.current.set(url, buffer);
      return buffer;
    }

    /**
     * Reverse Playback: decodes the deck's own current track (reusing
     * decodeTrackBuffer's cache — instant if a mashup already decoded this
     * URL), reverses the windowSec immediately preceding the current
     * playhead, and plays that reversed slice through a one-shot buffer
     * voice while the real <audio> element is paused (frozen at its current
     * position). Ends on its own (source.onended) and hands back to the
     * <audio> element at the exact same position it was frozen at — the
     * reversed slice plays what already happened, so forward playback
     * resumes from the same point, not further ahead.
     */
    async function startReversePlayback(deckId: DeckId, windowSec: number) {
      if (reverseRef.current || reverseStartingRef.current) return;
      const state = useStore.getState();
      const track = state.currentTrack;
      if (!track || track.source !== "local" || deckId !== activeDeckRef.current) return;
      const trackIdAtStart = track.id;
      reverseStartingRef.current = true;
      try {
        const ctx = audioCtxRef.current;
        const masterGain = masterGainRef.current;
        const el = deckEl(deckId);
        const nodes = deckNodesRef.current[deckId];
        if (!ctx || !masterGain || !el || !nodes) return;

        const buffer = await decodeTrackBuffer(ctx, playUrl(track));

        // The world may have moved on while decoding — abort rather than
        // reverse a slice that's no longer where playback actually is.
        if (reverseRef.current || transitionRef.current || mashupRef.current || tempoRampRef.current) return;
        if (useStore.getState().currentTrack?.id !== trackIdAtStart) return;
        if (activeDeckRef.current !== deckId || loadedTrackId.current[deckId] !== trackIdAtStart) return;

        const entryTrackTimeSec = el.currentTime;
        const sliceStartSec = Math.max(0, entryTrackTimeSec - windowSec);
        const sliceDurSec = entryTrackTimeSec - sliceStartSec;
        if (sliceDurSec < 0.2) return; // too close to the top of the file for a meaningful reverse

        const sampleRate = buffer.sampleRate;
        const startSample = Math.floor(sliceStartSec * sampleRate);
        const endSample = Math.floor(entryTrackTimeSec * sampleRate);
        const length = endSample - startSample;
        const reversedBuffer = ctx.createBuffer(buffer.numberOfChannels, length, sampleRate);
        for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
          const src = buffer.getChannelData(ch).subarray(startSample, endSample);
          reversedBuffer.copyToChannel(reverseSamples(src), ch);
        }

        const source = ctx.createBufferSource();
        source.buffer = reversedBuffer;
        const gain = ctx.createGain();
        source.connect(gain);
        gain.connect(masterGain);

        const now = ctx.currentTime;
        const fadeSec = Math.min(REVERSE_SWAP_FADE_SEC, sliceDurSec / 4);
        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(1, now + fadeSec);
        gain.gain.setValueAtTime(1, now + sliceDurSec - fadeSec);
        gain.gain.linearRampToValueAtTime(0, now + sliceDurSec);

        nodes.gain.gain.cancelScheduledValues(now);
        nodes.gain.gain.setValueAtTime(nodes.gain.gain.value, now);
        nodes.gain.gain.linearRampToValueAtTime(0, now + fadeSec);

        el.pause();
        source.start(now);

        const active: ActiveReverse = { deckId, entryTrackTimeSec, source, gain };
        reverseRef.current = active;
        source.onended = () => {
          if (reverseRef.current === active) completeReversePlayback(active);
        };
      } finally {
        reverseStartingRef.current = false;
      }
    }

    /** Hands Reverse Playback back to the deck's own <audio> element at the exact position it was frozen at, then tears the buffer-voice down — mirrors completeTempoRamp's own handoff shape. */
    function completeReversePlayback(r: ActiveReverse) {
      const ctx = audioCtxRef.current;
      const el = deckEl(r.deckId);
      const nodes = deckNodesRef.current[r.deckId];
      if (ctx && el && nodes) {
        el.currentTime = r.entryTrackTimeSec;
        el.play().catch(() => {});
        const now = ctx.currentTime;
        nodes.gain.gain.cancelScheduledValues(now);
        nodes.gain.gain.setValueAtTime(nodes.gain.gain.value, now);
        nodes.gain.gain.linearRampToValueAtTime(1, now + REVERSE_SWAP_FADE_SEC);
      }
      reverseRef.current = null;
    }

    /**
     * Starts a matched mashup: decodes the incoming track, plays it
     * tempo/key-matched over the still-playing outgoing deck via a
     * SoundTouchJS voice, and schedules the full gain choreography as one
     * native curve (mashupGainCurves) up front — only tempo/pitch easing
     * and the eventual handoff need a JS tick, since SoundTouchJS's
     * tempo/pitch aren't AudioParams.
     */
    async function startMashup(nextTrack: LocalTrack, plan: MashupPlan) {
      if (transitionRef.current || mashupRef.current || mashupStartingRef.current) return;
      mashupStartingRef.current = true;
      const currentTrackIdAtStart = useStore.getState().currentTrack?.id;
      try {
        const ctx = audioCtxRef.current;
        const masterGain = masterGainRef.current;
        if (!ctx || !masterGain) return;

        const buffer = await decodeTrackBuffer(ctx, playUrl(nextTrack));

        // The world may have moved on while we were decoding (track
        // skipped, a transition started some other way) — abort rather
        // than layer a mashup onto a pairing that's no longer current.
        const state = useStore.getState();
        if (transitionRef.current || mashupRef.current) return;
        if (state.currentTrack?.id !== currentTrackIdAtStart || state.queue[0]?.id !== nextTrack.id) return;

        const fromDeckId = activeDeckRef.current;
        const toDeckId: DeckId = fromDeckId === "A" ? "B" : "A";
        const fromNodes = deckNodesRef.current[fromDeckId];
        if (!fromNodes) return;

        const voice = createTimeStretchVoice(ctx, buffer, {
          tempo: plan.tempoRatio,
          pitchSemitones: plan.pitchSemitones,
          maxSourceSec: plan.durationSec * Math.max(1, plan.tempoRatio) + 10,
        });
        voice.setStartFraction(Math.max(0, Math.min(1, plan.entryOffsetSec / buffer.duration)));
        const voiceGain = ctx.createGain();
        voiceGain.gain.value = 0;
        voice.node.connect(voiceGain);
        voiceGain.connect(masterGain);

        const now = ctx.currentTime;
        const { outCurve, inCurve } = mashupGainCurves();
        fromNodes.gain.gain.cancelScheduledValues(now);
        fromNodes.gain.gain.setValueCurveAtTime(outCurve, now, plan.durationSec);
        voiceGain.gain.cancelScheduledValues(now);
        voiceGain.gain.setValueCurveAtTime(inCurve, now, plan.durationSec);

        const mashup: ActiveMashup = {
          fromDeckId,
          toDeckId,
          nextTrack,
          plan,
          voice,
          voiceGain,
          startTime: performance.now(),
          lastTickTime: performance.now(),
          durationMs: Math.max(1, plan.durationSec) * 1000,
          trackTimeElapsedSec: 0,
          currentTempo: plan.tempoRatio,
          tickIntervalId: null,
        };
        mashupRef.current = mashup;
        useStore.getState().setIsTransitioning(true);
        useStore.getState().setActiveTransitionRationale(plan.rationale);
        // MashupPlan has no shortWhy of its own (a different scoring system
        // from mix-engine.ts's transitions) — a mashup is by definition
        // already tempo/key-matched, so a static phrase is accurate here.
        useStore.getState().setActiveTransitionShortWhy("Mashing up a tempo + key match");

        // Resolve phase starts at this fraction of the total duration — the
        // last stretch of mashupGainCurves' own resolve taper, kept in sync
        // so the tempo/pitch easing lands right as the gain hand-off does.
        const resolveStartRatio = 0.7;
        const tick = () => {
          const m = mashupRef.current;
          if (!m) return;
          const nowMs = performance.now();
          const realDeltaSec = (nowMs - m.lastTickTime) / 1000;
          m.trackTimeElapsedSec += realDeltaSec * m.currentTempo;
          m.lastTickTime = nowMs;

          const progress = Math.min(1, (nowMs - m.startTime) / m.durationMs);
          if (progress >= resolveStartRatio) {
            const localProgress = (progress - resolveStartRatio) / (1 - resolveStartRatio);
            m.currentTempo = m.plan.tempoRatio + (1 - m.plan.tempoRatio) * localProgress;
            m.voice.setTempo(m.currentTempo);
            m.voice.setPitchSemitones(m.plan.pitchSemitones * (1 - localProgress));
          }
          if (progress >= 1) {
            if (m.tickIntervalId != null) clearInterval(m.tickIntervalId);
            completeMashup(m);
          }
        };
        mashup.tickIntervalId = setInterval(tick, TICK_INTERVAL_MS);
      } catch {
        // Fetch/decode/SoundTouchJS failure — just skip this mashup
        // attempt. tryAutoTransition falls through to a normal transition
        // on a later tick since mashupRef never got populated.
      } finally {
        mashupStartingRef.current = false;
      }
    }

    /** Hands the mashup off to a normal <audio> deck at the exact position the buffer-voice reached, then tears the buffer-voice down — the rest of the app (transition timing, ambience, analysis) goes right back to reasoning about the normal two-deck world afterward. */
    function completeMashup(m: ActiveMashup) {
      const ctx = audioCtxRef.current;
      const idleEl = deckEl(m.toDeckId);
      const idleNodes = deckNodesRef.current[m.toDeckId];
      if (ctx && idleEl && idleNodes) {
        attachIncomingSource(idleEl, m.toDeckId, m.nextTrack);
        idleEl.currentTime = m.plan.entryOffsetSec + m.trackTimeElapsedSec;
        idleEl.playbackRate = 1;
        idleNodes.gain.gain.cancelScheduledValues(ctx.currentTime);
        idleNodes.gain.gain.setValueAtTime(1, ctx.currentTime);
        idleEl.play().catch(() => {});
      }

      // A brief overlap (same track, same position, both at native tempo/
      // pitch by now) before killing the buffer-voice — guards against any
      // <audio> element play() start latency producing a gap, without
      // risking an audible clash since both sides are playing identical
      // content at this instant.
      const fromDeckId = m.fromDeckId;
      setTimeout(() => {
        try {
          m.voice.stop();
          m.instVoice?.stop();
        } catch {
          // Already stopped — harmless.
        }
        m.instGain?.disconnect();
        m.releaseKeys?.forEach((key) => mashupBufferCacheRef.current.delete(key));
        const fromEl = deckEl(fromDeckId);
        if (fromEl) {
          fromEl.pause();
          fromEl.playbackRate = 1;
        }
        resetDeckNodes(fromDeckId, 1);
        loadedTrackId.current[fromDeckId] = null;
      }, 150);

      activeDeckRef.current = m.toDeckId;
      setActiveDeck(m.toDeckId);
      mashupRef.current = null;
      mashupLastAtRef.current = Date.now();
      useStore.getState().setVocalMashup(null);
      useStore.getState().setIsTransitioning(false);
      useStore.getState().setActiveTransitionRationale(null);
    useStore.getState().setActiveTransitionShortWhy(null);
      useStore.getState().next();
    }

    /** The incoming track's first voiced moment, read from its decoded vocal stem (null when it has none). */
    function firstVoiceSec(vocal: AudioBuffer): number | null {
      // Averaged down to a quarter of the rate (plenty for "is there a voice"), so the transient is a fraction of the stem.
      const DECIMATE = 4;
      const mono = new Float32Array(Math.ceil(vocal.length / DECIMATE));
      const weight = 1 / (vocal.numberOfChannels * DECIMATE);
      for (let ch = 0; ch < vocal.numberOfChannels; ch++) {
        const data = vocal.getChannelData(ch);
        for (let i = 0; i < data.length; i++) mono[Math.floor(i / DECIMATE)] += data[i] * weight;
      }
      const first = voiceMapFromStem(mono, vocal.sampleRate / DECIMATE).segments[0];
      return first ? first[0] : null;
    }

    /** The incoming track's instrumental (its mix minus its vocal stem) as a decoded buffer, cached under `key`. */
    function instrumentalBuffer(ctx: AudioContext, key: string, mix: AudioBuffer, vocal: AudioBuffer): AudioBuffer {
      const cached = mashupBufferCacheRef.current.get(key);
      if (cached) return cached;
      const channels = (b: AudioBuffer) => Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));
      const inst = instrumentalFromMixAndVocal(channels(mix), channels(vocal));
      const out = ctx.createBuffer(inst.length, mix.length, mix.sampleRate);
      inst.forEach((data, c) => out.copyToChannel(data as Float32Array<ArrayBuffer>, c));
      mashupBufferCacheRef.current.set(key, out);
      return out;
    }

    /**
     * The vocal mashup (lib/vocalMashup.ts): the outgoing track's singing is over, so the incoming track's separated
     * vocal rides its instrumental on the next bar line, tempo- and key-matched, for about half a minute; then the
     * incoming instrumental (its mix minus that vocal) comes in as the outgoing track fades, and tempo and pitch ease
     * home before the incoming track carries on at its own speed. It runs as an ActiveMashup, so the existing
     * hand-off (completeMashup), cancellation and the "no normal triggers while it runs" guard all apply. Resolves
     * without starting anything (so the normal transition takes the exit) on any staleness, decode failure, or a plan
     * that doesn't fit the room left in the file.
     */
    async function startVocalMashup(nextTrack: LocalTrack, vocalUrl: string) {
      if (transitionRef.current || mashupRef.current || mashupStartingRef.current) return;
      mashupStartingRef.current = true;
      vocalMashupPrepRef.current = true;
      const fromTrackIdAtStart = useStore.getState().currentTrack?.id;
      const stale = () => {
        const s = useStore.getState();
        return (
          transitionRef.current != null ||
          mashupRef.current != null ||
          s.currentTrack?.id !== fromTrackIdAtStart ||
          s.queue[0]?.id !== nextTrack.id
        );
      };
      // What exists only for this mashup, so a failure at any point can put it all back.
      const instKey = `inst:${nextTrack.id}:${vocalUrl}`;
      let voicesToStop: TimeStretchVoice[] = [];
      let gainsToDisconnect: GainNode[] = [];
      let startedFromDeck: DeckId | null = null;
      let handedOff = false;
      try {
        const ctx = audioCtxRef.current;
        const masterGain = masterGainRef.current;
        if (!ctx || !masterGain) return;

        const [vocalBuf, mixBuf] = await withTimeout(
          Promise.all([decodeTrackBuffer(ctx, vocalUrl), decodeTrackBuffer(ctx, nextTrack.sourceUrl)]),
          VOCAL_MASHUP_PREP_TIMEOUT_MS,
          "Vocal mashup buffers"
        );
        if (stale()) return;
        const instBuf = instrumentalBuffer(ctx, instKey, mixBuf, vocalBuf);
        const nextFirstVoice = firstVoiceSec(vocalBuf);

        const fromDeckId = activeDeckRef.current;
        const fromEl = deckEl(fromDeckId);
        const fromNodes = deckNodesRef.current[fromDeckId];
        const state = useStore.getState();
        const track = state.currentTrack;
        if (!fromEl || !fromNodes || !track || track.source !== "local") return;
        const plan = planVocalMashup({
          current: { track, analysis: getAnalysis(track.id) },
          next: { track: nextTrack, analysis: getAnalysis(nextTrack.id) },
          currentTimeSec: fromEl.currentTime,
          currentDurationSec: fromEl.duration,
          voiceCutoffSec: voiceCutoffSec(state.trackVoiceMaps[track.id], fromEl.duration),
          nextFirstVoiceSec: nextFirstVoice,
        });
        if (!plan) return;

        // The vocal comes in on the outgoing track's next bar line; it keeps playing normally while we wait.
        await new Promise<void>((resolve) => setTimeout(resolve, plan.startDelaySec * 1000));
        if (stale() || fromEl.paused) return;

        const toDeckId: DeckId = fromDeckId === "A" ? "B" : "A";
        const mashupSourceSec = plan.totalSec * Math.max(1, plan.tempoRatio) + 10;
        const vocalVoice = createTimeStretchVoice(ctx, vocalBuf, { tempo: plan.tempoRatio, pitchSemitones: plan.pitchSemitones, maxSourceSec: mashupSourceSec });
        const instVoice = createTimeStretchVoice(ctx, instBuf, { tempo: plan.tempoRatio, pitchSemitones: plan.pitchSemitones, maxSourceSec: mashupSourceSec });
        voicesToStop = [vocalVoice, instVoice];
        vocalVoice.setStartFraction(Math.max(0, Math.min(1, plan.entryOffsetSec / vocalBuf.duration)));
        instVoice.setStartFraction(Math.max(0, Math.min(1, plan.entryOffsetSec / instBuf.duration)));
        const vocalGain = ctx.createGain();
        vocalGain.gain.value = 0;
        vocalVoice.node.connect(vocalGain);
        vocalGain.connect(masterGain);
        const instGain = ctx.createGain();
        instGain.gain.value = 0;
        instVoice.node.connect(instGain);
        instGain.connect(masterGain);
        gainsToDisconnect = [vocalGain, instGain];
        startedFromDeck = fromDeckId;

        const now = ctx.currentTime;
        const curves = vocalMashupGainCurves(plan);
        fromNodes.gain.gain.cancelScheduledValues(now);
        fromNodes.gain.gain.setValueCurveAtTime(curves.out, now, plan.totalSec);
        vocalGain.gain.setValueCurveAtTime(curves.vocal, now, plan.totalSec);
        instGain.gain.setValueCurveAtTime(curves.inst, now, plan.totalSec);

        const mashup: ActiveMashup = {
          fromDeckId,
          toDeckId,
          nextTrack,
          plan: toMashupPlan(plan),
          voice: vocalVoice,
          voiceGain: vocalGain,
          startTime: performance.now(),
          lastTickTime: performance.now(),
          durationMs: Math.max(1, plan.totalSec) * 1000,
          trackTimeElapsedSec: 0,
          currentTempo: plan.tempoRatio,
          tickIntervalId: null,
          instVoice,
          instGain,
          vocal: plan,
          releaseKeys: [instKey, nextTrack.sourceUrl],
        };
        mashupRef.current = mashup;
        handedOff = true;
        useStore.getState().setIsTransitioning(true);
        useStore.getState().setActiveTransitionRationale(plan.rationale);
        useStore.getState().setActiveTransitionShortWhy("Vocal mashup over the instrumental");

        let lastStatusMs = 0;
        let lastStatusPhase = "";
        const tick = () => {
          const m = mashupRef.current;
          if (!m || !m.vocal || !m.instVoice) return;
          const nowMs = performance.now();
          m.trackTimeElapsedSec += ((nowMs - m.lastTickTime) / 1000) * m.currentTempo;
          m.lastTickTime = nowMs;
          const elapsedSec = (nowMs - m.startTime) / 1000;
          // Held at the match through the hold, then eased home across the hand-off.
          const { tempo, pitchSemitones } = vocalMashupTempoPitchAt(m.vocal, elapsedSec);
          m.currentTempo = tempo;
          m.voice.setTempo(tempo);
          m.instVoice.setTempo(tempo);
          m.voice.setPitchSemitones(pitchSemitones);
          m.instVoice.setPitchSemitones(pitchSemitones);
          // The audio runs on every tick; the status the DJ board shows only needs a few updates a second.
          const phase = vocalMashupPhase(m.vocal, elapsedSec);
          if (nowMs - lastStatusMs >= VOCAL_MASHUP_STATUS_INTERVAL_MS || phase !== lastStatusPhase) {
            lastStatusMs = nowMs;
            lastStatusPhase = phase;
            const gains = vocalMashupGainsAt(m.vocal, elapsedSec);
            useStore.getState().setVocalMashup({
              nextTitle: m.nextTrack.title,
              phase,
              elapsedSec,
              totalSec: m.vocal.totalSec,
              tempo,
              pitchSemitones,
              outGain: gains.out,
              vocalGain: gains.vocal,
              instGain: gains.inst,
            });
          }
          if (elapsedSec >= m.vocal.totalSec) {
            if (m.tickIntervalId != null) clearInterval(m.tickIntervalId);
            completeMashup(m);
          }
        };
        mashup.tickIntervalId = setInterval(tick, TICK_INTERVAL_MS);
      } catch {
        // Decode/fetch/timeout failure — skip the mashup; the normal transition takes the exit on a later tick.
      } finally {
        mashupStartingRef.current = false;
        vocalMashupPrepRef.current = false;
        if (!handedOff) {
          // It never started (or failed part-way): stop anything already running, give back the outgoing deck's
          // gain, and drop the buffers that were decoded only for this attempt.
          voicesToStop.forEach((v) => {
            try {
              v.stop();
            } catch {
              // Already stopped — harmless.
            }
          });
          gainsToDisconnect.forEach((g) => g.disconnect());
          if (startedFromDeck) resetDeckNodes(startedFromDeck, 1);
          mashupBufferCacheRef.current.delete(instKey);
          mashupBufferCacheRef.current.delete(nextTrack.sourceUrl);
        }
      }
    }

    /** The playing track's position, seconds into it, while a Song Sync morph is carrying playback on its voice: where the audio being heard comes from, as the voice itself reports it. */
    function songSyncPlayheadSec(s: ActiveSongSync): number {
      return Math.max(0, s.voice.getPositionSec());
    }

    function writeSongSyncStatus(s: ActiveSongSync, patch: Partial<SongSyncStatus>) {
      s.status = { ...s.status, ...patch };
      useStore.getState().setSongSync(s.status);
    }

    /**
     * Song Sync Mode (lib/songSync.ts): the playing track becomes the next one. A fresh SyncReport is built and the AI
     * DJ confirms or overrides the plan while the playing track's buffer decodes; then, on the playing track's next
     * bar line, its <audio> element is swapped for a SoundTouchJS voice whose tempo and pitch are walked, bar by bar,
     * onto the incoming track's (songSyncTick), the incoming track is pre-rolled silently and nudged into phase, and a
     * plain two-bar volume hand-over finishes it (completeSongSync). Resolves true once the morph is running, false
     * when there was no morph to do (no plan, stale, nothing decoded, no room): the caller then uses the ordinary
     * transition.
     */
    async function startSongSync(nextTrack: LocalTrack): Promise<boolean> {
      if (
        songSyncRef.current ||
        songSyncStartingRef.current ||
        transitionRef.current ||
        mashupRef.current ||
        mashupStartingRef.current ||
        tempoRampRef.current ||
        tempoRampStartingRef.current ||
        loopRef.current ||
        backspinRef.current ||
        reverseRef.current ||
        vocalMashupPrepRef.current
      ) {
        return false;
      }
      const ctx = audioCtxRef.current;
      const masterGain = masterGainRef.current;
      const fromDeckId = activeDeckRef.current;
      const toDeckId: DeckId = fromDeckId === "A" ? "B" : "A";
      const fromEl = deckEl(fromDeckId);
      const toEl = deckEl(toDeckId);
      const fromNodes = deckNodesRef.current[fromDeckId];
      const toNodes = deckNodesRef.current[toDeckId];
      const track = useStore.getState().currentTrack;
      if (!ctx || !masterGain || !fromEl || !toEl || !fromNodes || !toNodes || !track) return false;
      if (track.source !== "local" || fromEl.paused || !Number.isFinite(fromEl.duration) || fromEl.duration <= 0) return false;

      songSyncStartingRef.current = true;
      const fromTrackId = track.id;
      // While the sync is set up (the buffer decodes, the AI DJ confirms), keep reading where the playing track's <audio>
      // clock sits against the audio clock: the hand-over below is timed from their steady mean, not from one jittery reading.
      // A reading is only valid while the element plays straight on at normal speed: a seek, a pause or another playbackRate
      // makes the two clocks stop advancing together, so the readings so far are dropped. In a hidden tab the timer runs about
      // once a second, so a last reading is taken when the offset is used (below) as well.
      let clockSamples: number[] = [];
      const sampleClock = () => {
        if (fromEl.paused || fromEl.seeking || fromEl.playbackRate !== 1) {
          clockSamples = [];
          return;
        }
        clockSamples = addElementClockSample(clockSamples, fromEl.currentTime - ctx.currentTime);
      };
      sampleClock();
      const clockTimer = setInterval(sampleClock, SONG_SYNC_CLOCK_SAMPLE_MS);
      const stale = () => {
        const s = useStore.getState();
        return (
          transitionRef.current != null ||
          mashupRef.current != null ||
          s.currentTrack?.id !== fromTrackId ||
          s.queue[0]?.id !== nextTrack.id ||
          !s.isPlaying
        );
      };
      let voice: TimeStretchVoice | null = null;
      let voiceGain: GainNode | null = null;
      let swapScheduled: { atCtx: number; deckGain: number } | null = null;
      let running = false;
      try {
        const aAnalysis = getAnalysis(track.id);
        const bAnalysis = getAnalysis(nextTrack.id);
        const report = buildSyncReport({
          current: { track, analysis: aAnalysis },
          next: { track: nextTrack, analysis: bAnalysis },
          currentElapsedSec: fromEl.currentTime,
        });
        const first = planSongSync(report);
        if (!first.ok) return false;
        let plan = first.plan;
        useStore.getState().setSongSync(initialSongSyncStatus(plan, nextTrack.title, "analyzing"));

        // The audio engineer's report is built; the AI DJ confirms or overrides it while A's buffer decodes.
        const [bufA, review] = await Promise.all([
          withTimeout(decodeTrackBuffer(ctx, playUrl(track)), SONG_SYNC_DECODE_TIMEOUT_MS, "Song sync buffer"),
          requestSyncReview({ currentTitle: track.title, nextTitle: nextTrack.title, report, plan }),
        ]);
        if (stale()) return false;
        const overrides = overridesFromReview(review);
        if (Object.keys(overrides).length > 0) {
          const again = planSongSync(report, overrides);
          if (again.ok) plan = again.plan;
        }

        // Start on A's next bar line, and make the whole morph + crossfade fit in what is left of A and of B.
        const startAt = nextGridPointAfter(aAnalysis, fromEl.currentTime + SONG_SYNC_MIN_LEAD_SEC);
        const fitted = fitMorphToRoom(plan, fromEl.duration - startAt);
        if (!fitted) return false;
        plan = fitted;
        const barSrcSec = (4 * 60) / plan.bpmFrom;
        const entryRaw = report.mixInMs / 1000;
        const entryB = nextGridPointAfter(bAnalysis, Math.max(entryRaw, SONG_SYNC_MIN_ENTRY_SEC) - 0.01);
        const { crossfadeSec } = songSyncHandOverTiming(plan.bpmTo, MAX_OVERLAP_SEC);
        if (nextTrack.durationSec - entryB < crossfadeSec + 10) return false; // not enough of B left after the entry
        const note = review.listenerNote;
        useStore.getState().setSongSync({ ...initialSongSyncStatus(plan, nextTrack.title, "analyzing"), listenerNote: note });
        useStore.getState().setActiveTransitionRationale(note);
        useStore.getState().setActiveTransitionShortWhy(`Morphing into ${nextTrack.title}`);

        // The hand-over is scheduled on the audio clock, not done when this loop happens to notice the bar line: the
        // stretcher voice is created now, told to stay silent until the bar line's exact audio-clock time and then start
        // there, and the deck's gain and the voice's gain cross over on that same schedule (both play identical audio,
        // so the overlap is not heard). A late timer can no longer leave a hole at the swap.
        const barSrcSecForVoice = (4 * 60) / plan.bpmFrom;
        const maxSourceSec =
          (plan.morphBars + SONG_SYNC_MAX_LOCK_EXTENSIONS + SONG_SYNC_CROSSFADE_BARS + SONG_SYNC_VOICE_SLACK_BARS) *
            barSrcSecForVoice *
            Math.max(1, plan.rateTarget) +
          5;
        // The bar line on the audio clock: where it will be by the element's steady clock offset, or (with too few readings,
        // a decode that finished at once) by one reading of the element's clock.
        clearInterval(clockTimer);
        sampleClock();
        const clockOffset = estimateElementClockOffset(clockSamples);
        const tBarCtx =
          (clockOffset == null ? ctx.currentTime + Math.max(0, startAt - fromEl.currentTime) : Math.max(ctx.currentTime, startAt - clockOffset)) +
          SONG_SYNC_CLOCK_OFFSET_SEC;
        // A morph that holds the tempo and the key never changes the outgoing track at all, so it plays it untouched
        // (sample for sample, no stretching) instead of passing it through the stretcher for nothing.
        const untouched = plan.direction === "hold" && plan.pitchTargetSemitones === 0;
        voice = createTimeStretchVoice(ctx, bufA, { tempo: 1, pitchSemitones: 0, maxSourceSec, exact: untouched });
        voice.setStartFraction(Math.max(0, Math.min(1, startAt / bufA.duration)), tBarCtx);
        voiceGain = ctx.createGain();
        voiceGain.gain.value = 0;
        voice.node.connect(voiceGain);
        voiceGain.connect(masterGain);
        voiceGain.gain.setValueAtTime(0, tBarCtx);
        voiceGain.gain.linearRampToValueAtTime(1, tBarCtx + SONG_SYNC_SWAP_FADE_SEC);
        const deckGainBefore = fromNodes.gain.gain.value;
        fromNodes.gain.gain.cancelScheduledValues(ctx.currentTime);
        fromNodes.gain.gain.setValueAtTime(deckGainBefore, tBarCtx);
        fromNodes.gain.gain.linearRampToValueAtTime(0, tBarCtx + SONG_SYNC_SWAP_FADE_SEC);
        swapScheduled = { atCtx: tBarCtx, deckGain: deckGainBefore };

        // While waiting for the bar line the playhead should only creep up to it. A seek (the seek effect can't cancel a
        // morph that hasn't started) shows as a jump out of that range: the plan was made for another place in the song, so give up.
        const waitFromSec = fromEl.currentTime;
        let jumped = false;
        await new Promise<void>((resolve) => {
          const id = setInterval(() => {
            const t = fromEl.currentTime;
            if (t < waitFromSec - SONG_SYNC_JUMP_TOLERANCE_SEC || t > startAt + SONG_SYNC_JUMP_TOLERANCE_SEC) jumped = true;
            if (stale() || jumped || fromEl.paused || t >= startAt) {
              clearInterval(id);
              resolve();
            }
          }, SONG_SYNC_POLL_MS);
        });
        if (stale() || jumped || fromEl.paused) return false;

        setTimeout(() => {
          if (songSyncRef.current?.fromDeckId === fromDeckId) fromEl.pause();
        }, SONG_SYNC_SWAP_OVERLAP_MS);

        const status: SongSyncStatus = { ...initialSongSyncStatus(plan, nextTrack.title, "morphing"), listenerNote: note };
        const s: ActiveSongSync = {
          fromDeckId,
          toDeckId,
          fromTrackId,
          nextTrack,
          plan,
          voice,
          voiceGain,
          morphStartSrcSec: startAt,
          barSrcSec,
          entryB,
          rate: 1,
          pitch: 0,
          tXfWallMs: null,
          bStarted: false,
          bPlaying: false,
          bPlayFailures: 0,
          lockedStreak: 0,
          lastNudgeMs: 0,
          phaseReadings: [],
          extensions: 0,
          crossfadeScheduled: false,
          crossfadeStartMs: 0,
          crossfadeEndMs: 0,
          status,
          lastBar: 0,
          lastStatusMs: 0,
          tickIntervalId: null,
        };
        songSyncRef.current = s;
        running = true;
        useStore.getState().setIsTransitioning(true);
        useStore.getState().setSongSync(status);
        s.tickIntervalId = setInterval(songSyncTick, SONG_SYNC_TICK_MS);
      } catch {
        // Decode/fetch/timeout/SoundTouchJS failure: no morph, the ordinary transition takes the exit.
      } finally {
        clearInterval(clockTimer);
        songSyncStartingRef.current = false;
        if (!running) {
          try {
            voice?.stop();
          } catch {
            // Already stopped — harmless.
          }
          voiceGain?.disconnect();
          if (swapScheduled) {
            // The morph never ran but the hand-over was already scheduled: give the deck its gain back, smoothly if the
            // swap had already begun.
            const now = ctx.currentTime;
            fromNodes.gain.gain.cancelScheduledValues(now);
            if (now >= swapScheduled.atCtx) {
              fromNodes.gain.gain.setValueAtTime(fromNodes.gain.gain.value, now);
              fromNodes.gain.gain.linearRampToValueAtTime(swapScheduled.deckGain, now + SONG_SYNC_SWAP_FADE_SEC);
            } else {
              fromNodes.gain.gain.setValueAtTime(swapScheduled.deckGain, now);
            }
          }
          useStore.getState().setSongSync(null);
          // Only clear the board's text if nothing else owns it.
          if (!transitionRef.current && !mashupRef.current) {
            useStore.getState().setActiveTransitionRationale(null);
            useStore.getState().setActiveTransitionShortWhy(null);
          }
        }
      }
      return running;
    }

    /** Loads the incoming track on the idle deck, silent and paused. songSyncTick starts it playing the moment it would be at (or past) the top of the file, positioned so that its bar line `entryB` reaches the speakers exactly when the playing track's bar line does at the crossfade start, then measures how close that is and nudges it. */
    function armSongSyncIncoming(s: ActiveSongSync) {
      const ctx = audioCtxRef.current;
      const toEl = deckEl(s.toDeckId);
      const toNodes = deckNodesRef.current[s.toDeckId];
      if (!ctx || !toEl || !toNodes) return;
      toEl.pause();
      attachIncomingSource(toEl, s.toDeckId, s.nextTrack);
      toEl.currentTime = 0;
      toEl.playbackRate = 1;
      toNodes.gain.gain.cancelScheduledValues(ctx.currentTime);
      toNodes.gain.gain.setValueAtTime(0, ctx.currentTime);
      s.bStarted = true;
    }

    /**
     * Schedules the two-bar hand-over as native gain curves starting at the estimated crossfade start: the playing voice falls, the incoming deck rises, on the table in lib/songSync.ts. At a slow tempo two bars
     * is longer than MAX_OVERLAP_SEC, so the hand-over starts late (the first song plays on alone) and still ends where the crossfade ends.
     */
    function scheduleSongSyncCrossfade(s: ActiveSongSync, nowMs: number) {
      const ctx = audioCtxRef.current;
      const toNodes = deckNodesRef.current[s.toDeckId];
      if (!ctx || !toNodes || s.tXfWallMs == null) return;
      const { handOverSec, startOffsetSec } = songSyncHandOverTiming(s.plan.bpmTo, MAX_OVERLAP_SEC);
      const delaySec = Math.max(0.01, (s.tXfWallMs - nowMs) / 1000);
      const t0 = ctx.currentTime + delaySec + startOffsetSec;
      const curves = songSyncCrossfadeCurves();
      s.voiceGain.gain.cancelScheduledValues(ctx.currentTime);
      s.voiceGain.gain.setValueAtTime(1, ctx.currentTime);
      s.voiceGain.gain.setValueCurveAtTime(curves.a, t0, handOverSec);
      toNodes.gain.gain.cancelScheduledValues(ctx.currentTime);
      toNodes.gain.gain.setValueAtTime(0, ctx.currentTime);
      toNodes.gain.gain.setValueCurveAtTime(curves.b, t0, handOverSec);
      s.crossfadeScheduled = true;
      s.crossfadeStartMs = nowMs + (delaySec + startOffsetSec) * 1000; // when the hand-over itself starts, so the board says "crossfading" only once both songs can be heard
      s.crossfadeEndMs = s.crossfadeStartMs + handOverSec * 1000;
    }

    function songSyncTick() {
      const s = songSyncRef.current;
      const ctx = audioCtxRef.current;
      if (!s || !ctx) return;
      const store = useStore.getState();
      // The user moved on (skipped, picked something else) or paused: stand down.
      if (store.currentTrack?.id !== s.fromTrackId || store.queue[0]?.id !== s.nextTrack.id || !store.isPlaying) {
        cancelSongSync();
        return;
      }
      const nowMs = performance.now();
      const plan = s.plan;

      // Where the playing track is in the morph, in its own bars; tempo and pitch follow it.
      const barsElapsed = (songSyncPlayheadSec(s) - s.morphStartSrcSec) / s.barSrcSec;
      const morph = songSyncStateAt(plan, barsElapsed);
      if (Math.abs(morph.rate - s.rate) > 1e-5) {
        s.voice.setTempo(morph.rate);
        s.rate = morph.rate;
      }
      if (Math.abs(morph.pitchSemitones - s.pitch) > 1e-3) {
        s.voice.setPitchSemitones(morph.pitchSemitones);
        s.pitch = morph.pitchSemitones;
      }
      const morphDone = barsElapsed >= plan.morphBars;
      const barRealSec = s.barSrcSec / Math.max(0.5, morph.rate);

      // When the crossfade will start: the end of the morph on the clock, smoothed so the position's block-sized steps
      // don't jitter it. Once the morph has arrived it is fixed (a late phase lock only ever pushes it a bar later).
      if (!s.crossfadeScheduled && !morphDone) {
        const realToEnd = morphRealSeconds(plan, Math.min(Math.max(barsElapsed, 0), plan.morphBars), plan.morphBars, s.barSrcSec);
        const estimate = nowMs + realToEnd * 1000;
        s.tXfWallMs = s.tXfWallMs == null ? estimate : s.tXfWallMs * 0.7 + estimate * 0.3;
      } else if (!s.crossfadeScheduled && s.tXfWallMs == null) {
        s.tXfWallMs = nowMs;
      }
      const untilCrossfadeSec = s.tXfWallMs == null ? Infinity : (s.tXfWallMs - nowMs) / 1000;

      // Load the incoming track a few bars early, silently.
      if (!s.bStarted && !s.crossfadeScheduled && untilCrossfadeSec <= Math.max(SONG_SYNC_MIN_PREROLL_SEC, SONG_SYNC_PREROLL_BARS * barRealSec)) {
        armSongSyncIncoming(s);
      }

      // Where the incoming track should be right now: its entry bar line lands on the crossfade start. It starts playing
      // once that is at or past the top of the file, then is measured against it and nudged into phase (silent, so a seek is free).
      let errorMs: number | null = s.status.phaseErrorMs;
      const toEl = deckEl(s.toDeckId);
      const expected = s.tXfWallMs == null ? null : s.entryB - (s.tXfWallMs - nowMs) / 1000;
      if (s.bStarted && !s.bPlaying && !s.crossfadeScheduled && toEl && expected != null && expected >= 0 && s.bPlayFailures < SONG_SYNC_MAX_PLAY_FAILURES) {
        toEl.currentTime = expected;
        s.bPlaying = true;
        toEl.play().catch(() => {
          // Refused (the source changed under it, autoplay, a decode error): the next tick tries again, a few times.
          if (songSyncRef.current === s) {
            s.bPlaying = false;
            s.bPlayFailures += 1;
          }
        });
      }
      if (s.bPlaying && !s.crossfadeScheduled && toEl && expected != null && !toEl.paused && !toEl.seeking && toEl.readyState >= 2) {
        // One reading jitters by a few ms, so the phase is the mean of the latest few; it is judged, and shown, once there are
        // enough. A reading far past the jitter is acted on at once: averaging would only delay moving a track that is plainly off.
        const reading = toEl.currentTime - expected;
        s.phaseReadings = addPhaseReading(s.phaseReadings, reading);
        const gross = Math.abs(reading) > SONG_SYNC_GROSS_PHASE_SEC;
        const err = gross ? reading : averagedPhaseError(s.phaseReadings);
        if (err != null) {
          errorMs = err * 1000;
          const inTolerance = Math.abs(err) <= SONG_SYNC_PHASE_TOLERANCE_SEC;
          if (inTolerance) s.lockedStreak += 1;
          else s.lockedStreak = 0;
          if (!inTolerance && nowMs - s.lastNudgeMs > SONG_SYNC_NUDGE_COOLDOWN_MS && untilCrossfadeSec > 0.4) {
            toEl.currentTime = Math.max(0, toEl.currentTime - err);
            s.lastNudgeMs = nowMs;
            s.lockedStreak = 0;
            s.phaseReadings = [];
          }
        }
      }
      const locked = s.lockedStreak >= SONG_SYNC_LOCK_STREAK;
      const incomingPlaying = s.bPlaying && toEl != null && !toEl.paused && !toEl.ended;

      // The morph has arrived: go as soon as the phase is locked (waiting a bar or two for it, then going regardless).
      if (!s.crossfadeScheduled && morphDone && untilCrossfadeSec <= 0.15) {
        if (!s.bStarted) {
          armSongSyncIncoming(s);
          s.extensions += 1;
          if (s.tXfWallMs != null) s.tXfWallMs += barRealSec * 1000;
        } else if (incomingPlaying && locked) {
          scheduleSongSyncCrossfade(s, nowMs);
        } else if (s.extensions >= SONG_SYNC_MAX_LOCK_EXTENSIONS) {
          // Out of bars to wait. Go if the incoming deck is playing, locked or not; if it never started, stand down
          // (the playing track carries on, and the ordinary transition takes the exit) rather than fade into silence.
          if (incomingPlaying) {
            scheduleSongSyncCrossfade(s, nowMs);
          } else {
            cancelSongSync();
            return;
          }
        } else {
          s.extensions += 1;
          s.lockedStreak = 0;
          s.phaseReadings = []; // the target moves a bar: readings against the old one no longer count
          if (s.tXfWallMs != null) s.tXfWallMs += barRealSec * 1000;
        }
      }

      if (s.crossfadeScheduled && nowMs >= s.crossfadeEndMs + 60) {
        completeSongSync(s);
        return;
      }

      // The board's mirror: numbers change on the bar line (stepped), the phase on its own events.
      const whole = Math.min(plan.morphBars, Math.floor(Math.max(0, barsElapsed)));
      const stepped = songSyncStateAt(plan, morphDone ? plan.morphBars : whole);
      const phase: SongSyncPhase = s.crossfadeScheduled
        ? nowMs >= s.crossfadeStartMs
          ? "crossfading"
          : "locked"
        : !morphDone
          ? "morphing"
          : locked
            ? "locked"
            : "aligning";
      const bar = morphDone ? plan.morphBars : whole + 1;
      if (bar !== s.lastBar || phase !== s.status.phase || nowMs - s.lastStatusMs >= 250) {
        s.lastBar = bar;
        s.lastStatusMs = nowMs;
        writeSongSyncStatus(s, {
          phase,
          bar,
          bpmNow: stepped.bpm,
          pitchNow: stepped.pitchSemitones,
          phaseErrorMs: errorMs,
        });
      }
    }

    /** The crossfade is over: the playing track is silent, so its voice and deck are released, the incoming deck becomes the active one at its own tempo and key, and the queue moves on. */
    function completeSongSync(s: ActiveSongSync) {
      if (s.tickIntervalId != null) clearInterval(s.tickIntervalId);
      songSyncRef.current = null;
      try {
        s.voice.stop();
      } catch {
        // Already stopped — harmless.
      }
      s.voiceGain.disconnect();
      const fromEl = deckEl(s.fromDeckId);
      if (fromEl) {
        fromEl.pause();
        fromEl.playbackRate = 1;
      }
      const toEl = deckEl(s.toDeckId);
      if (toEl) toEl.playbackRate = 1;
      resetDeckNodes(s.fromDeckId, 1);
      resetDeckNodes(s.toDeckId, 1);
      loadedTrackId.current[s.fromDeckId] = null;
      activeDeckRef.current = s.toDeckId;
      setActiveDeck(s.toDeckId);
      ambientResumeAfterRef.current = Date.now() + AMBIENT_RESUME_SETTLE_MS;
      const store = useStore.getState();
      store.setIsTransitioning(false);
      store.setActiveTransitionRationale(null);
      store.setActiveTransitionShortWhy(null);
      store.setSongSync({ ...s.status, phase: "done", bar: s.plan.morphBars, bpmNow: s.plan.bpmTo, pitchNow: s.plan.pitchTargetSemitones });
      setTimeout(() => {
        if (useStore.getState().songSync?.phase === "done") useStore.getState().setSongSync(null);
      }, SONG_SYNC_DONE_LINGER_MS);
      store.next();
    }

    /** SYNC pressed on a pair of labelled songs that calls for a sound: lines it up on the next good line. False when SYNC should morph as usual. */
    function syncWithSound(): boolean {
      if (songSyncRef.current || songSyncStartingRef.current) return false;
      const state = useStore.getState();
      const track = state.currentTrack;
      const nextTrack = state.queue[0];
      const el = deckEl(activeDeckRef.current);
      if (!el || !state.isPlaying || track?.source !== "local" || nextTrack?.source !== "local") return false;
      if (!playableInsert(state, track, nextTrack)?.only) return false;
      insertRef.current = newInsertJob(`${track.id}>${nextTrack.id}`, true, () => manualSongSync(null));
      state.setInsertMixPending(true);
      // true too when it gave up at once: its fallback has then already run the morph
      return tryInsert(track, nextTrack, el.currentTime, el.duration) || insertRef.current?.status === "off";
    }

    /** SYNC pressed, or Mix Now while Song Sync Mode is on: morph into the next track now. With nothing to morph (no trusted tempo, too far apart, no room) a Mix Now carries on with the ordinary transition; a SYNC press says why it couldn't. */
    function manualSongSync(ordinary: (() => void) | null) {
      if (songSyncRef.current || songSyncStartingRef.current) return;
      const state = useStore.getState();
      const nextTrack = state.queue[0];
      if (!state.currentTrack || state.currentTrack.source !== "local" || !nextTrack || nextTrack.source !== "local") {
        if (ordinary) ordinary();
        else state.reportSyncError("SYNC needs two local tracks: the next one in the queue isn't one.");
        return;
      }
      void startSongSync(nextTrack).then((started) => {
        if (started) return;
        if (ordinary) ordinary();
        else useStore.getState().reportSyncError("Can't sync these two: their tempos are unclear or too far apart.");
      });
    }

    /**
     * Begins gliding the outgoing deck's own track from its native tempo
     * toward nextTrack's native tempo, using a SoundTouchJS buffer-voice in
     * place of the deck's <audio> element — the same swap technique the
     * mashup engine uses, just run on the other side, so the change is
     * genuinely independent of pitch instead of a playbackRate shift. Only
     * called for a plan.category === "tempo-ramp" pairing that already
     * passed isTempoRampEligible(); safe to call speculatively — bails out
     * on any staleness (track changed mid-decode) or if there isn't enough
     * runway left for a worthwhile ramp.
     */
    async function startTempoRamp(
      track: LocalTrack,
      nextTrack: Track,
      currentAnalysis: TrackAnalysis,
      nextAnalysis: TrackAnalysis
    ) {
      if (transitionRef.current || mashupRef.current || tempoRampRef.current || tempoRampStartingRef.current) return;
      tempoRampStartingRef.current = true;
      const trackIdAtStart = track.id;
      const nextTrackIdAtStart = nextTrack.id;
      try {
        const ctx = audioCtxRef.current;
        const masterGain = masterGainRef.current;
        if (!ctx || !masterGain) return;

        const deckId = activeDeckRef.current;
        const el = deckEl(deckId);
        const nodes = deckNodesRef.current[deckId];
        if (!el || !nodes) return;

        const buffer = await decodeTrackBuffer(ctx, playUrl(track));

        // The world may have moved on while decoding — abort rather than
        // ramp a pairing that's no longer current.
        const state = useStore.getState();
        if (transitionRef.current || mashupRef.current || tempoRampRef.current) return;
        if (state.currentTrack?.id !== trackIdAtStart || state.queue[0]?.id !== nextTrackIdAtStart) return;
        if (activeDeckRef.current !== deckId) return;

        const entryTrackTimeSec = el.currentTime;
        const remainingSec = buffer.duration - entryTrackTimeSec;
        // Not enough runway left for a worthwhile ramp — skip it, the
        // existing incoming-deck playbackRate ramp in startTransition still
        // covers this pairing as a fallback.
        if (remainingSec < TEMPO_RAMP_PRE_WINDOW_SEC * 0.5) return;

        const targetTempo = 1 / bestTempoRatio(currentAnalysis.bpm, nextAnalysis.bpm);

        const voice = createTimeStretchVoice(ctx, buffer, {
          tempo: 1,
          pitchSemitones: 0,
          maxSourceSec: TEMPO_RAMP_PRE_WINDOW_SEC * Math.max(1, targetTempo) + 10,
        });
        voice.setStartFraction(Math.max(0, Math.min(1, entryTrackTimeSec / buffer.duration)));
        const voiceGain = ctx.createGain();
        voiceGain.gain.value = 0;
        voice.node.connect(voiceGain);
        voiceGain.connect(masterGain);

        // The voice starts a short lead from now (it needs the lead to get ready without stalling the audio thread), with its
        // start advanced by that lead, so it is exactly where the deck's own element will be then. The swap is timed from
        // when the voice starts, not from now, or the deck would fade out before the voice could be heard.
        const now = ctx.currentTime;
        const swapAt = voice.startAtContextSec ?? now;
        voiceGain.gain.setValueAtTime(0, swapAt);
        voiceGain.gain.linearRampToValueAtTime(1, swapAt + TEMPO_RAMP_SWAP_FADE_SEC);
        nodes.gain.gain.cancelScheduledValues(now);
        nodes.gain.gain.setValueAtTime(nodes.gain.gain.value, swapAt);
        nodes.gain.gain.linearRampToValueAtTime(0, swapAt + TEMPO_RAMP_SWAP_FADE_SEC);

        // Brief overlap while the voice spins up — both sides play identical
        // content from the same position at this instant, so a moment of
        // overlap is inaudible, unlike a gap would be.
        setTimeout(() => {
          el.pause();
        }, Math.max(0, (swapAt - now) * 1000) + 150);

        const ramp: ActiveTempoRamp = {
          deckId,
          trackId: trackIdAtStart,
          nextTrackId: nextTrackIdAtStart,
          voice,
          voiceGain,
          entryTrackTimeSec,
          targetTempo,
          startTime: performance.now(),
          durationMs: TEMPO_RAMP_PRE_WINDOW_SEC * 1000,
          lastTickTime: performance.now(),
          trackTimeElapsedSec: 0,
          currentTempo: 1,
          tickIntervalId: null,
        };
        tempoRampRef.current = ramp;

        const tick = () => {
          const r = tempoRampRef.current;
          if (!r) return;
          // Staleness guard: if the pairing this ramp was computed for no
          // longer matches reality (track skipped/changed underneath it),
          // cancel outright rather than keep gliding toward a stale target.
          const s = useStore.getState();
          if (s.currentTrack?.id !== r.trackId || s.queue[0]?.id !== r.nextTrackId) {
            if (r.tickIntervalId != null) clearInterval(r.tickIntervalId);
            cancelTempoRamp();
            return;
          }
          const nowMs = performance.now();
          const realDeltaSec = (nowMs - r.lastTickTime) / 1000;
          r.trackTimeElapsedSec += realDeltaSec * r.currentTempo;
          r.lastTickTime = nowMs;

          const progress = Math.min(1, (nowMs - r.startTime) / r.durationMs);
          r.currentTempo = 1 + (r.targetTempo - 1) * progress;
          r.voice.setTempo(r.currentTempo);

          if (progress >= 1) {
            if (r.tickIntervalId != null) clearInterval(r.tickIntervalId);
            completeTempoRamp(r);
          }
        };
        ramp.tickIntervalId = setInterval(tick, TICK_INTERVAL_MS);
      } catch {
        // Decode/SoundTouchJS failure — just skip the pre-ramp.
        // tryAutoTransition falls back to the existing incoming-deck
        // playbackRate ramp at blend time.
      } finally {
        tempoRampStartingRef.current = false;
      }
    }

    /** Hands the tempo ramp back to the deck's own <audio> element at the matched rate it reached, then tears the buffer-voice down — mirrors completeMashup's own brief-overlap handoff. */
    function completeTempoRamp(r: ActiveTempoRamp) {
      const ctx = audioCtxRef.current;
      const el = deckEl(r.deckId);
      const nodes = deckNodesRef.current[r.deckId];
      if (ctx && el && nodes) {
        el.currentTime = r.entryTrackTimeSec + r.trackTimeElapsedSec;
        el.playbackRate = r.targetTempo;
        el.play().catch(() => {});
        const now = ctx.currentTime;
        nodes.gain.gain.cancelScheduledValues(now);
        nodes.gain.gain.setValueAtTime(nodes.gain.gain.value, now);
        nodes.gain.gain.linearRampToValueAtTime(1, now + TEMPO_RAMP_SWAP_FADE_SEC);
        r.voiceGain.gain.cancelScheduledValues(now);
        r.voiceGain.gain.setValueAtTime(r.voiceGain.gain.value, now);
        r.voiceGain.gain.linearRampToValueAtTime(0, now + TEMPO_RAMP_SWAP_FADE_SEC);
      }

      const voice = r.voice;
      setTimeout(() => {
        try {
          voice.stop();
        } catch {
          // Already stopped — harmless.
        }
      }, 150);

      tempoRampRef.current = null;
      tempoRampCompletedPairRef.current = `${r.trackId}>${r.nextTrackId}`;
    }

    /** A synthesized noise-decay impulse response standing in for a real captured hall/stadium recording — no bundled audio asset, same zero-asset approach as every other FX in this app. Built once and shared across every deck's ConvolverNode. */
    function getStadiumImpulseResponse(ctx: AudioContext): AudioBuffer {
      if (stadiumIrRef.current) return stadiumIrRef.current;
      const durationSec = 3.2;
      const sampleCount = Math.floor(ctx.sampleRate * durationSec);
      const buffer = ctx.createBuffer(2, sampleCount, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const data = buffer.getChannelData(ch);
        for (let i = 0; i < sampleCount; i++) {
          const t = i / sampleCount;
          const decay = Math.pow(1 - t, 2.2); // slow, dense tail — reads as a big room, not a small one
          data[i] = (Math.random() * 2 - 1) * decay;
        }
      }
      stadiumIrRef.current = buffer;
      return buffer;
    }

    /**
     * Lazily builds the vocal-forward reverb/delay send for one deck, tapped
     * from that deck's existing (already-connected) filter node — built
     * once per deck, then reused on every later vocal-echo trigger.
     *
     * Rough vocal isolation via mid/side processing: most pop/EDM mixes
     * place vocals near-center, so boosting mid ((L+R)*0.5) while
     * subtracting side ((L-R)*0.5) is a real, if approximate, mixing-
     * engineer technique for pulling vocal-ish content forward — not a
     * guess. It's not true source separation (that needs a Demucs/
     * Spleeter-class ML model, out of scope for a browser tab), so
     * instruments panned near-center bleed through too.
     */
    function getOrCreateVocalEchoNodes(deckId: DeckId, ctx: AudioContext, deckNodes: DeckNodes, masterGain: GainNode): VocalEchoNodes {
      const existing = vocalEchoNodesRef.current[deckId];
      if (existing) return existing;

      const splitter = ctx.createChannelSplitter(2);
      deckNodes.filter.connect(splitter);

      const midL = ctx.createGain();
      midL.gain.value = 0.5;
      const midR = ctx.createGain();
      midR.gain.value = 0.5;
      const sideL = ctx.createGain();
      sideL.gain.value = 0.5;
      const sideR = ctx.createGain();
      sideR.gain.value = -0.5;
      splitter.connect(midL, 0);
      splitter.connect(midR, 1);
      splitter.connect(sideL, 0);
      splitter.connect(sideR, 1);

      const midSum = ctx.createGain();
      midSum.gain.value = 1.4; // boost the (rough) vocal-forward center
      const sideSum = ctx.createGain();
      sideSum.gain.value = -0.6; // subtract the (rough) stereo-width content
      midL.connect(midSum);
      midR.connect(midSum);
      sideL.connect(sideSum);
      sideR.connect(sideSum);

      const vocalForward = ctx.createGain();
      midSum.connect(vocalForward);
      sideSum.connect(vocalForward);

      const convolver = ctx.createConvolver();
      convolver.buffer = getStadiumImpulseResponse(ctx);
      convolver.normalize = true;
      const reverbGain = ctx.createGain();
      vocalForward.connect(convolver);
      convolver.connect(reverbGain);

      const slapDelay = ctx.createDelay(1);
      slapDelay.delayTime.value = 0.11;
      const slapFeedback = ctx.createGain();
      slapFeedback.gain.value = 0.28;
      const delayGain = ctx.createGain();
      delayGain.gain.value = 0.7;
      vocalForward.connect(slapDelay);
      slapDelay.connect(slapFeedback);
      slapFeedback.connect(slapDelay);
      slapDelay.connect(delayGain);

      const sendGain = ctx.createGain();
      sendGain.gain.value = 0;
      reverbGain.connect(sendGain);
      delayGain.connect(sendGain);
      sendGain.connect(masterGain);

      // Direct (dry) send for the acapella drop — plays the isolated
      // vocal-forward signal alone, without the reverb/delay coloring,
      // while the main deck gain is ducked. Silent by default, same as sendGain.
      const dryGain = ctx.createGain();
      dryGain.gain.value = 0;
      vocalForward.connect(dryGain);
      dryGain.connect(masterGain);

      const nodes: VocalEchoNodes = {
        splitter,
        vocalForward,
        convolver,
        reverbGain,
        slapDelay,
        slapFeedback,
        delayGain,
        sendGain,
        dryGain,
      };
      vocalEchoNodesRef.current[deckId] = nodes;
      return nodes;
    }

    /**
     * The acoustic-feel + stadium-echo vocal moment: gently rolls off harsh
     * highs and heavy low end on the deck's normal signal (an EQ move, no
     * new nodes) while ramping up the vocal-forward reverb/delay send —
     * both ease back to neutral by the end, never a sudden drop.
     */
    function triggerVocalEcho(deckId: DeckId, windowSec: number) {
      const ctx = audioCtxRef.current;
      const masterGain = masterGainRef.current;
      const nodes = deckNodesRef.current[deckId];
      if (!ctx || !masterGain || !nodes) return;
      const vocalNodes = getOrCreateVocalEchoNodes(deckId, ctx, nodes, masterGain);
      const now = ctx.currentTime;

      nodes.filter.type = "lowpass";
      nodes.filter.frequency.cancelScheduledValues(now);
      nodes.filter.frequency.setValueAtTime(20000, now);
      nodes.filter.frequency.linearRampToValueAtTime(3200, now + windowSec * 0.3);
      nodes.filter.frequency.setValueAtTime(3200, now + windowSec * 0.7);
      nodes.filter.frequency.linearRampToValueAtTime(20000, now + windowSec);

      nodes.lowShelf.gain.cancelScheduledValues(now);
      nodes.lowShelf.gain.setValueAtTime(0, now);
      nodes.lowShelf.gain.linearRampToValueAtTime(-8, now + windowSec * 0.3);
      nodes.lowShelf.gain.setValueAtTime(-8, now + windowSec * 0.7);
      nodes.lowShelf.gain.linearRampToValueAtTime(0, now + windowSec);

      nodes.delaySend.gain.cancelScheduledValues(now);
      nodes.delaySend.gain.setValueAtTime(nodes.delaySend.gain.value, now);
      nodes.delaySend.gain.linearRampToValueAtTime(0, now + windowSec * 0.3);

      vocalNodes.sendGain.gain.cancelScheduledValues(now);
      vocalNodes.sendGain.gain.setValueAtTime(0, now);
      vocalNodes.sendGain.gain.linearRampToValueAtTime(0.9, now + windowSec * 0.3);
      vocalNodes.sendGain.gain.setValueAtTime(0.9, now + windowSec * 0.7);
      vocalNodes.sendGain.gain.linearRampToValueAtTime(0, now + windowSec);
    }

    /**
     * A standalone backspin flourish — reuses the same ease-out deceleration
     * curve as the Spinback/Brake transition, but as an in-track ad-lib: rides
     * the active deck's own playbackRate down toward BRAKE_MIN_RATE and back
     * to 1, never touching gain, so there's never a moment of silence.
     * Guarded by backspinRef so a track change or seek mid-backspin can
     * cancel it before it applies a stale rate to whatever loads next.
     */
    function triggerBackspin(deckId: DeckId, windowSec: number) {
      if (backspinRef.current) return;
      const el = deckEl(deckId);
      if (!el) return;
      const decelRatio = 0.75;
      const decelMs = windowSec * decelRatio * 1000;
      const recoverMs = windowSec * (1 - decelRatio) * 1000;
      const startedAt = performance.now();
      const intervalId = setInterval(() => {
        const b = backspinRef.current;
        if (!b) return;
        const loopEl = deckEl(b.deckId);
        if (!loopEl) return;
        const elapsed = performance.now() - startedAt;
        if (elapsed < decelMs) {
          const progress = elapsed / decelMs;
          const eased = 1 - Math.pow(1 - progress, 3);
          loopEl.playbackRate = 1 - eased * (1 - BRAKE_MIN_RATE);
        } else if (elapsed < decelMs + recoverMs) {
          const progress = (elapsed - decelMs) / recoverMs;
          loopEl.playbackRate = BRAKE_MIN_RATE + progress * (1 - BRAKE_MIN_RATE);
        } else {
          loopEl.playbackRate = 1;
          clearInterval(b.intervalId);
          backspinRef.current = null;
        }
      }, TICK_INTERVAL_MS);
      backspinRef.current = { deckId, intervalId };
    }

    /**
     * The freeform beat-loop primitive: repeats a short beat-aligned segment
     * of the *currently playing* track by rewinding the active <audio>
     * element's own currentTime back to startSec once it reaches endSec —
     * no separate buffer voice, no new node graph, so release after the
     * final repeat is inherently seamless (playback simply stops being
     * rewound and continues forward exactly as it already was).
     * Honest limitation: the loop-back splice isn't zero-crossing-aligned;
     * beat-grid snapping keeps it landing on-beat, but a very quiet click at
     * the seam is possible on some material.
     */
    function startBeatLoop(
      deckId: DeckId,
      analysis: TrackAnalysis,
      currentTimeSec: number,
      barsCount: number,
      repeatCount: number
    ) {
      if (loopRef.current) return;
      const el = deckEl(deckId);
      if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
      const startSec = useStore.getState().quantizeEnabled
        ? snapToBeatGrid(currentTimeSec, analysis.beatGridOffsetSec, analysis.bpm)
        : currentTimeSec;
      const effectiveBpm = analysis.bpm > 0 ? analysis.bpm : 120;
      const endSec = startSec + (barsCount * 4 * 60) / effectiveBpm;
      if (endSec >= el.duration - 1) return;

      const loop: ActiveLoop = { deckId, startSec, endSec, repeatsRemaining: repeatCount, tickIntervalId: null };
      loop.tickIntervalId = setInterval(() => {
        const l = loopRef.current;
        if (!l) return;
        const loopEl = deckEl(l.deckId);
        if (!loopEl) return;
        if (loopEl.currentTime >= l.endSec) {
          l.repeatsRemaining -= 1;
          if (l.repeatsRemaining <= 0) {
            if (l.tickIntervalId != null) clearInterval(l.tickIntervalId);
            loopRef.current = null;
            return;
          }
          loopEl.currentTime = l.startSec;
        }
      }, TICK_INTERVAL_MS);
      loopRef.current = loop;
    }

    /** Starts (or restarts, if one's already running) a real, indefinite Loop In/Out on `deckId` between `startSec`/`endSec` — held until releaseManualLoop() is called, unlike startBeatLoop's fixed repeat count above. Used both by the manual Loop In/Out controls and by the "loop-hold" transition dispatch below. */
    function startManualLoop(deckId: DeckId, startSec: number, endSec: number) {
      releaseManualLoop();
      const loop: ActiveManualLoop = { deckId, startSec, endSec, tickIntervalId: null };
      loop.tickIntervalId = setInterval(() => {
        const l = manualLoopRef.current;
        if (!l) return;
        const el = deckEl(l.deckId);
        if (!el) return;
        if (el.currentTime >= l.endSec) el.currentTime = l.startSec;
      }, TICK_INTERVAL_MS);
      manualLoopRef.current = loop;
      useStore.getState().setManualLoopState(true, startSec, endSec);
    }

    /** Manual "Loop In" — captures the live playhead as the loop's start point (quantized to the beat grid if Quantize is on) without activating anything yet, mirroring a real CDJ's Loop In button. Loop Out (below) is what actually starts the loop. */
    function setLoopIn(deckId: DeckId) {
      const el = deckEl(deckId);
      const trackId = useStore.getState().currentTrack?.source === "local" ? useStore.getState().currentTrack!.id : null;
      if (!el || !trackId) return;
      const analysis = getAnalysis(trackId);
      const raw = el.currentTime;
      const snapped =
        useStore.getState().quantizeEnabled && analysis.bpm > 0
          ? snapToBeatGrid(raw, analysis.beatGridOffsetSec, analysis.bpm)
          : raw;
      useStore.getState().setManualLoopState(false, snapped, null);
    }

    /** Manual "Loop Out" — captures the live playhead as the end point and activates the loop (same quantize treatment as Loop In). No-ops if Loop In was never set, or if the captured range is empty/inverted. */
    function setLoopOut(deckId: DeckId) {
      const el = deckEl(deckId);
      const inSec = useStore.getState().manualLoopInSec;
      if (!el || inSec == null) return;
      const trackId = useStore.getState().currentTrack?.source === "local" ? useStore.getState().currentTrack!.id : null;
      if (!trackId) return;
      const analysis = getAnalysis(trackId);
      const raw = el.currentTime;
      const snapped =
        useStore.getState().quantizeEnabled && analysis.bpm > 0
          ? snapToBeatGrid(raw, analysis.beatGridOffsetSec, analysis.bpm)
          : raw;
      if (snapped <= inSec) return;
      startManualLoop(deckId, inSec, snapped);
    }

    /**
     * Ducks the deck's normal mix down while bringing the isolated
     * vocal-forward signal up to play alone, dry, for a phrase — then
     * reverses both. Reuses the same M/S tap built for the vocal-echo
     * moment; both sides only ever ramp, so the full mix is always heard
     * fading back in rather than snapping back.
     */
    function triggerAcapellaDrop(deckId: DeckId, windowSec: number) {
      const ctx = audioCtxRef.current;
      const masterGain = masterGainRef.current;
      const nodes = deckNodesRef.current[deckId];
      if (!ctx || !masterGain || !nodes) return;
      const vocalNodes = getOrCreateVocalEchoNodes(deckId, ctx, nodes, masterGain);
      const now = ctx.currentTime;
      const duckedLevel = 0.08;

      nodes.gain.gain.cancelScheduledValues(now);
      nodes.gain.gain.setValueAtTime(nodes.gain.gain.value, now);
      nodes.gain.gain.linearRampToValueAtTime(duckedLevel, now + windowSec * 0.15);
      nodes.gain.gain.setValueAtTime(duckedLevel, now + windowSec * 0.85);
      nodes.gain.gain.linearRampToValueAtTime(1, now + windowSec);

      vocalNodes.dryGain.gain.cancelScheduledValues(now);
      vocalNodes.dryGain.gain.setValueAtTime(0, now);
      vocalNodes.dryGain.gain.linearRampToValueAtTime(1.6, now + windowSec * 0.15);
      vocalNodes.dryGain.gain.setValueAtTime(1.6, now + windowSec * 0.85);
      vocalNodes.dryGain.gain.linearRampToValueAtTime(0, now + windowSec);
    }

    /** Occasional mid-track FX — never during an active transition, gated by ambienceEnabled/ambienceFrequency and shouldTriggerAmbience()'s own cooldown/energy-curve logic. */
    function tryAmbience() {
      if (!TRANSITION_FX_ENABLED) return; // Song Sync Mode: only the music
      if (
        transitionRef.current ||
        mashupRef.current ||
        loopRef.current ||
        backspinRef.current ||
        tempoRampRef.current ||
        songSyncRef.current ||
        songSyncStartingRef.current
      )
        return;
      const state = useStore.getState();
      if (!state.ambienceEnabled || state.ambienceFrequency === "off") return;
      const track = state.currentTrack;
      if (!track) return;
      const activeEl = deckEl(activeDeckRef.current);
      const ctx = audioCtxRef.current;
      if (!activeEl || !ctx) return;
      const currentTime = activeEl.currentTime;

      if (ambienceStateRef.current.trackId !== track.id) {
        ambienceStateRef.current = { trackId: track.id, lastTriggeredSec: null };
      }
      const cue = shouldTriggerAmbience({
        analysis: getAnalysis(track.id),
        durationSec: track.durationSec,
        currentTimeSec: currentTime,
        lastTriggeredSec: ambienceStateRef.current.lastTriggeredSec,
        frequency: state.ambienceFrequency,
      });
      if (!cue) return;
      ambienceStateRef.current.lastTriggeredSec = currentTime;

      if (cue.effect === "riser") {
        startRiserLayer(ctx, cue.windowSec);
      } else if (cue.effect === "echo-tail") {
        const nodes = deckNodesRef.current[activeDeckRef.current];
        if (!nodes) return;
        const now = ctx.currentTime;
        nodes.delaySend.gain.cancelScheduledValues(now);
        nodes.delaySend.gain.setValueAtTime(0, now);
        nodes.delaySend.gain.linearRampToValueAtTime(ECHO_WET_LEVEL, now + cue.windowSec * 0.6);
        nodes.delaySend.gain.linearRampToValueAtTime(0, now + cue.windowSec);
      } else if (cue.effect === "vocal-echo") {
        triggerVocalEcho(activeDeckRef.current, cue.windowSec);
      } else if (cue.effect === "backspin") {
        triggerBackspin(activeDeckRef.current, cue.windowSec);
      } else if (cue.effect === "acapella-drop") {
        triggerAcapellaDrop(activeDeckRef.current, cue.windowSec);
      } else if (cue.effect === "drum-break") {
        startBeatLoop(activeDeckRef.current, getAnalysis(track.id), currentTime, cue.barsCount, cue.repeatCount);
      }
    }

    /**
     * Beat-matched FX, in every playlist. The audio engineer finds the moments in the playing song that suit an effect
     * (a build-up, a drop, a breakdown) and which sound fits each, landing on the beat (lib/fxCues.ts); the AI DJ picks
     * which of those to play, with the engineer's own pick as the fallback (lib/ai-fx-plan.ts). This runs every tick:
     * it makes the plan once the song's beat grid is known, decodes the next effect ahead of time, and schedules it on
     * the audio clock a moment before it is due, from the deck's own position, so it starts on the beat chosen.
     * Gated by the Ambience switch and its frequency; which sounds may be used is getEligibleFX (Halloween ones only in
     * Spooky Music, and only they there). Never during a transition, mashup, loop or other special move, and never
     * over another FX. Not part of Song Sync: during a morph the song plays through a stretching voice whose tempo
     * moves bar by bar, so there is no steady grid to land on.
     */
    function trySmartFx() {
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      const state = useStore.getState();
      const memo = smartFxRef.current;
      const track = state.currentTrack;
      const el = deckEl(activeDeckRef.current);
      const playing = !!track && track.source === "local" && !!el && !el.paused && state.isPlaying;
      const morphing = !!(transitionRef.current || songSyncRef.current || songSyncStartingRef.current);

      /** Gives up the effect that was scheduled but has not sounded: it may be scheduled again if it is still in time. */
      const cancelPending = () => {
        if (memo.pendingId != null) {
          const id = memo.pendingId;
          memo.done.delete(id);
          memo.played = memo.played.filter((p) => p.id !== id);
        }
        memo.pendingId = null;
        memo.pendingAtCtx = null;
        memo.activeUntilCtx = null;
      };

      if (memo.pendingAtCtx != null && ctx.currentTime > memo.pendingAtCtx + 0.1) memo.pendingAtCtx = null; // it has begun sounding
      if (memo.activeUntilCtx != null && ctx.currentTime >= memo.activeUntilCtx) memo.activeUntilCtx = null; // and has finished
      if (memo.pendingAtCtx != null && (!playing || memo.trackId !== track?.id || morphing)) {
        // Scheduled but not sounding yet, and the moment is gone: a pause, a different song or a transition starting.
        cancelPending();
        stopFxLayer(0);
      } else if (memo.activeUntilCtx != null && morphing) {
        // Sounding as a transition begins: the bar grid it was placed on no longer holds, so let it go.
        memo.activeUntilCtx = null;
        stopFxLayer(0.5);
      }
      if (!track || !el || !playing) return;
      if (!state.ambienceEnabled || state.ambienceFrequency === "off") return;
      if (!state.fxLibraryLoaded) return;
      if (morphing || mashupRef.current || loopRef.current || backspinRef.current || tempoRampRef.current) return;

      if (memo.trackId !== track.id) {
        memo.planAbort?.abort();
        memo.trackId = track.id;
        memo.key = "";
        memo.status = "idle";
        memo.plan = [];
        memo.done = new Set();
        memo.played = [];
        memo.lastTimeSec = null;
      }
      const nowSec = el.currentTime;
      if (memo.lastTimeSec != null && nowSec < memo.lastTimeSec - 2) {
        // The playhead went back (a seek, or the song restarted): effects ahead of it may sound again.
        const ahead = memo.played.filter((p) => p.startSec > nowSec);
        for (const p of ahead) memo.done.delete(p.id);
        memo.played = memo.played.filter((p) => p.startSec <= nowSec);
      }
      memo.lastTimeSec = nowSec;

      const analysis = getAnalysis(track.id);
      const map = analysis.songMap;
      const pool = effectsPoolNow();
      const spooky = state.activePlaylistTheme === "spooky";
      const usableMap = !analysis.fallback && map && songMapMatchesBpm(map, analysis.bpm) ? map : null;
      const key = `${track.id}|${spooky}|${state.ambienceFrequency}|${pool.length}|${usableMap ? Math.round(usableMap.bpm * 10) : "none"}`;

      if (memo.key !== key) {
        memo.planAbort?.abort(); // a plan for the old key is no longer wanted: stop its Claude call too
        memo.key = key;
        memo.plan = [];
        memo.status = usableMap && pool.length > 0 ? "planning" : "ready"; // nothing to plan without a trustworthy grid or a sound
        if (usableMap && pool.length > 0) {
          const planKey = key;
          const abort = new AbortController();
          memo.planAbort = abort;
          requestFxPlan(
            {
              title: track.title,
              songMap: usableMap,
              voiceMap: state.trackVoiceMaps[track.id] ?? null,
              durationSec: track.durationSec,
              fromSec: nowSec,
              frequency: state.ambienceFrequency,
              spooky,
              pool,
              recentFxIds: memo.recent,
              prior: memo.played.map((p) => ({ startSec: p.startSec, endSec: p.endSec })),
            },
            abort.signal
          )
            .then((result) => {
              if (smartFxRef.current.key !== planKey) return; // the song, the playlist or the setting moved on meanwhile
              smartFxRef.current.plan = result.planned;
              smartFxRef.current.status = "ready";
            })
            .catch(() => {
              // A plan that could not be built: this song gets no effects, but never a stuck "planning" state.
              if (smartFxRef.current.key === planKey) smartFxRef.current.status = "ready";
            });
        }
        return;
      }
      if (memo.status !== "ready" || memo.plan.length === 0) return;
      if (fxLayerRef.current || fxLoadRef.current.loading) return; // one FX at a time

      const decision = nextFxToSchedule(memo.plan, nowSec, memo.done, el.playbackRate);
      if (decision.prefetch) {
        const fx = decision.prefetch.fx;
        decodeSpookyFx(ctx, fx.sourceUrl).catch(() => markSpookyFxFailed(fx));
      }
      if (!decision.schedule) return;
      const { item, delaySec } = decision.schedule;
      const atCtx = ctx.currentTime + delaySec;
      memo.done.add(item.id); // so it isn't scheduled twice while it decodes; un-marked below if it never starts
      memo.pendingId = item.id;
      memo.pendingAtCtx = atCtx;
      void startFxSound(item.fx, { atCtx, rate: item.rate * (el.playbackRate || 1) }).then((result) => {
        if (result === "played") {
          if (memo.pendingId !== item.id) {
            // Cancelled (a pause, a skip) while the file decoded: don't let it sound after all.
            stopFxLayer(0);
            return;
          }
          spookyFxRef.current.lastFxId = item.fx.id;
          memo.recent = [...memo.recent, item.fx.id].slice(-6);
          memo.played.push({ id: item.id, startSec: item.startSec, endSec: item.endSec });
          memo.activeUntilCtx = atCtx + (item.endSec - item.startSec) / (el.playbackRate || 1);
          return;
        }
        if (memo.pendingId === item.id) {
          memo.pendingId = null;
          memo.pendingAtCtx = null;
        }
        if (result === "failed") markSpookyFxFailed(item.fx); // stays marked: its file won't load
        else memo.done.delete(item.id); // never started: may be tried again if it is still in time
      });
    }

    /** In Spooky Music, the DJ dropping a random effect into the mix on its own — mainly in a track's build-up and at its drop (a small chance elsewhere), gated by the same on/off + frequency setting as the other mid-track FX, never during a transition or other special move. */
    function trySpookyFxMoment() {
      if (!TRANSITION_FX_ENABLED) return; // Song Sync Mode: only the music
      const state = useStore.getState();
      if (state.activePlaylistTheme !== "spooky") return;
      if (!state.ambienceEnabled || state.ambienceFrequency === "off") return;
      if (
        transitionRef.current ||
        mashupRef.current ||
        loopRef.current ||
        backspinRef.current ||
        tempoRampRef.current ||
        songSyncRef.current ||
        songSyncStartingRef.current
      )
        return;
      if (fxLayerRef.current || fxLoadRef.current.loading) return; // one FX at a time: don't cut across one that's playing
      const track = state.currentTrack;
      const activeEl = deckEl(activeDeckRef.current);
      if (!track || !activeEl || activeEl.paused) return;
      const currentTime = activeEl.currentTime;
      // The track's last stretch belongs to the transition (and its own FX)...
      if (track.durationSec - currentTime <= TRANSITION_LEAD_SEC) return;
      // ...and don't pile onto a mid-track effect (riser, echo...) that just fired.
      const ambience = ambienceStateRef.current;
      if (ambience.trackId === track.id && ambience.lastTriggeredSec != null) {
        const sinceAmbience = currentTime - ambience.lastTriggeredSec;
        if (sinceAmbience >= 0 && sinceAmbience < AMBIENCE_STACK_GUARD_SEC) return;
      }
      prefetchSpookyFx();
      if (!spookyFxRef.current.next) return; // no Effects sounds to play
      if (spookyFxRef.current.trackId !== track.id) {
        spookyFxRef.current.trackId = track.id;
        spookyFxRef.current.state = { lastPlayedSec: null, lastRollSec: null };
      }
      const analysis = getAnalysis(track.id);
      const moment = spookyMoment({
        analysis,
        durationSec: track.durationSec,
        currentTimeSec: currentTime,
        dropTargetSec:
          upcomingDropCueAtSec(resolveHotCues(track, analysis), currentTime - 2) ?? analysis.dropAtSec ?? null,
      });
      const decision = decideSpookyFx({
        moment,
        currentTimeSec: currentTime,
        frequency: state.ambienceFrequency,
        state: spookyFxRef.current.state,
      });
      // The cooldown (lastPlayedSec) is only recorded once an effect really sounds — markSpookyFxPlayed — so a file that fails to load doesn't burn it.
      spookyFxRef.current.state = { ...decision.state, lastPlayedSec: spookyFxRef.current.state.lastPlayedSec };
      if (decision.play) void playRandomFx();
    }

    /** Lazily builds (once) and returns one of the two ambient-background Web Audio slots, wired straight into the master graph. */
    function getOrCreateAmbientSlot(slot: "A" | "B"): AmbientSlot | null {
      const ctx = audioCtxRef.current;
      const masterGain = masterGainRef.current;
      if (!ctx || !masterGain) return null;
      const existing = ambientSlotsRef.current[slot];
      if (existing) return existing;
      const el = new Audio();
      el.preload = "auto";
      const source = ctx.createMediaElementSource(el);
      const gain = ctx.createGain();
      gain.gain.value = 0;
      source.connect(gain);
      gain.connect(masterGain);
      const created: AmbientSlot = { el, source, gain };
      ambientSlotsRef.current[slot] = created;
      return created;
    }

    /** A random halloween/spooky-affinied "background"-category FX, excluding one id (so back-to-back loops don't repeat the same clip) — null when the library has no eligible background FX, which is a graceful "no ambient layer" outcome, not an error. */
    function pickAmbientBackgroundFx(excludeId?: string | null) {
      const pool = ambientLoopPool();
      const others = pool.filter((fx) => fx.id !== excludeId);
      const choices = others.length > 0 ? others : pool;
      if (choices.length === 0) return null;
      return choices[Math.floor(Math.random() * choices.length)];
    }

    /** Cancels a pending `el.pause()` scheduled for this slot (see ambientPauseTimeoutsRef's own comment) — call before playing/reusing that slot. */
    function cancelAmbientPauseTimeout(slotKey: "A" | "B") {
      const existing = ambientPauseTimeoutsRef.current[slotKey];
      if (existing != null) {
        clearTimeout(existing);
        ambientPauseTimeoutsRef.current[slotKey] = null;
      }
    }

    /** Schedules `el.pause()` for this slot after delayMs, replacing (not stacking on top of) any pause already pending for it. */
    function scheduleAmbientPause(slotKey: "A" | "B", el: HTMLAudioElement, delayMs: number, onPaused?: () => void) {
      cancelAmbientPauseTimeout(slotKey);
      ambientPauseTimeoutsRef.current[slotKey] = setTimeout(() => {
        ambientPauseTimeoutsRef.current[slotKey] = null;
        el.pause();
        onPaused?.();
      }, delayMs);
    }

    /** The loop's level right now: the Ambience slider times the current duck ratio (lib/layerMix.ts). */
    function ambientVolumeNow(): number {
      return useStore.getState().ambienceLevel * duckRatio(ambientDuckStateRef.current);
    }

    /** Every Halloween "background" FX — the pool a loop is chosen from, and only ever while Spooky Music is active. No fallback to other sounds: with no Halloween loop there is simply no ambient layer. */
    function ambientLoopPool(): FxSound[] {
      const { fxLibrary, activePlaylistTheme } = useStore.getState();
      return getEligibleFX(fxLibrary, activePlaylistTheme === "spooky").filter((fx) => fx.category === "background");
    }

    /** Asks Claude (via /api/dj/next-loop; a random loop that isn't the previous one after 3s or on any failure — lib/loopApi.ts) which loop suits the current track. Never rejects; null only when there is no eligible loop. */
    async function chooseAmbientLoop(previousLoopId: string | null): Promise<FxSound | null> {
      const pool = ambientLoopPool();
      if (pool.length === 0) return null;
      const { currentTrack, trackAnalysis } = useStore.getState();
      const analysis = currentTrack ? trackAnalysis[currentTrack.id] : undefined;
      const fxId = await requestLoopPick(
        {
          title: currentTrack?.title ?? "",
          bpm: analysis && !analysis.fallback ? analysis.bpm : null,
          camelotKey: analysis?.camelotKey ?? null,
          mood: currentTrack?.tags && currentTrack.tags.length > 0 ? currentTrack.tags.join(", ") : null,
        },
        pool.map((fx) => ({ id: fx.id, name: fx.name, durationSec: fx.durationSec })),
        previousLoopId
      );
      return pool.find((fx) => fx.id === fxId) ?? null;
    }

    /** True while any crossfade-like process is under way: an ordinary transition, a mashup, a tempo ramp or a Song Sync morph. */
    function crossfadeActive(): boolean {
      return Boolean(
        transitionRef.current ||
          mashupRef.current ||
          tempoRampRef.current ||
          songSyncRef.current ||
          songSyncStartingRef.current
      );
    }

    /** Starts the loop layer with an AI-picked loop for the current track. Async (the pick is a network call), so ambientBusyRef stops the 500ms tick from stacking up requests while one is in flight; if Spooky was switched off meanwhile the result is dropped. */
    function startAmbientLayer() {
      if (ambientRunningRef.current || ambientBusyRef.current) return;
      // Don't spend a Claude call until there's an audio graph to play it on.
      if (!audioCtxRef.current || !masterGainRef.current) return;
      ambientBusyRef.current = true;
      const requestedTrackId = useStore.getState().currentTrack?.id ?? null;
      void chooseAmbientLoop(ambientCurrentFxIdRef.current).then((fx) => {
        ambientBusyRef.current = false;
        if (!fx || ambientRunningRef.current || useStore.getState().activePlaylistTheme !== "spooky") return;
        if (!TRANSITION_FX_ENABLED && crossfadeActive()) return; // a crossfade began while the loop was being picked
        const slot = getOrCreateAmbientSlot("A");
        const ctx = audioCtxRef.current;
        if (!slot || !ctx) return; // ctx went away — stays off until retried
        const { currentTrack, currentTimeSec, isTransitioning, ambienceLevel } = useStore.getState();
        ambientDuckStateRef.current = ambientDuckState(currentTimeSec, currentTrack?.durationSec ?? 0, isTransitioning);
        ambientLastLevelRef.current = ambienceLevel;
        // The track the pick was made for: if it changed while the pick was in
        // flight, the next tick sees the mismatch and picks again.
        ambientLastTrackIdRef.current = requestedTrackId;
        cancelAmbientPauseTimeout("A");
        activeAmbientSlotRef.current = "A";
        ambientCurrentFxIdRef.current = fx.id;
        slot.el.src = fx.sourceUrl;
        slot.el.currentTime = 0;
        slot.gain.gain.cancelScheduledValues(ctx.currentTime);
        slot.gain.gain.setValueAtTime(0, ctx.currentTime);
        slot.gain.gain.linearRampToValueAtTime(ambientVolumeNow(), ctx.currentTime + AMBIENT_FADE_SEC);
        slot.el.play().catch(() => {});
        ambientRunningRef.current = true;
        useStore.getState().setAmbienceActive(true);
      });
    }

    /** Fades both slots out (whichever is actually active, plus the other in case a crossfade was mid-flight) and stops them — the smooth "theme reset" this layer's half of, matching the 1s visual theme transition elsewhere. */
    function stopAmbientLayer(fadeSec = AMBIENT_FADE_SEC, unload = false) {
      if (!ambientRunningRef.current) return;
      ambientRunningRef.current = false;
      ambientCrossfadingRef.current = false;
      ambientDuckStateRef.current = "normal";
      ambientLastLevelRef.current = null;
      ambientLastTrackIdRef.current = null;
      useStore.getState().setAmbienceActive(false);
      const ctx = audioCtxRef.current;
      (["A", "B"] as const).forEach((key) => {
        const slot = ambientSlotsRef.current[key];
        if (!slot) return;
        if (ctx) {
          slot.gain.gain.cancelScheduledValues(ctx.currentTime);
          slot.gain.gain.setValueAtTime(slot.gain.gain.value, ctx.currentTime);
          slot.gain.gain.linearRampToValueAtTime(0, ctx.currentTime + fadeSec);
        }
        // `unload`: drop the file too, so a Halloween loop isn't left loaded once its playlist is gone.
        scheduleAmbientPause(
          key,
          slot.el,
          fadeSec * 1000 + 100,
          unload
            ? () => {
                slot.el.removeAttribute("src");
                slot.el.load();
              }
            : undefined
        );
      });
    }

    /** Crossfades the active slot into `nextFx` over fadeSec, the incoming ramp going to the loop's current level. */
    function crossfadeAmbientTo(nextFx: FxSound, fadeSec: number) {
      const ctx = audioCtxRef.current;
      const activeKey = activeAmbientSlotRef.current;
      const active = ambientSlotsRef.current[activeKey];
      const nextKey = activeKey === "A" ? "B" : "A";
      const nextSlot = getOrCreateAmbientSlot(nextKey);
      if (!ctx || !active || !nextSlot) return;

      const level = ambientVolumeNow();
      ambientCrossfadingRef.current = true;
      cancelAmbientPauseTimeout(nextKey);
      nextSlot.el.src = nextFx.sourceUrl;
      nextSlot.el.currentTime = 0;
      nextSlot.gain.gain.cancelScheduledValues(ctx.currentTime);
      nextSlot.gain.gain.setValueAtTime(0, ctx.currentTime);
      nextSlot.gain.gain.linearRampToValueAtTime(level, ctx.currentTime + fadeSec);
      nextSlot.el.play().catch(() => {});
      active.gain.gain.cancelScheduledValues(ctx.currentTime);
      active.gain.gain.setValueAtTime(active.gain.gain.value, ctx.currentTime);
      active.gain.gain.linearRampToValueAtTime(0, ctx.currentTime + fadeSec);

      activeAmbientSlotRef.current = nextKey;
      ambientCurrentFxIdRef.current = nextFx.id;
      scheduleAmbientPause(activeKey, active.el, fadeSec * 1000 + 200, () => {
        ambientCrossfadingRef.current = false;
      });
    }

    /** Moves the loop's gain to its target for the current duck state (energy window / last-15s-and-transition ducking, lib/layerMix.ts) and Ambience slider — a 5s ramp down into a transition, 4s back up after the next song starts, a short ramp otherwise, and near-instant when the slider itself moved. Cheap no-op when neither changed. */
    function applyAmbientDuck() {
      const ctx = audioCtxRef.current;
      const slot = ambientSlotsRef.current[activeAmbientSlotRef.current];
      if (!ctx || !slot || !ambientRunningRef.current) return;
      const { currentTrack, currentTimeSec, isTransitioning, ambienceLevel } = useStore.getState();
      const nextState = ambientDuckState(currentTimeSec, currentTrack?.durationSec ?? 0, isTransitioning);
      const prevState = ambientDuckStateRef.current;
      const levelChanged = ambienceLevel !== ambientLastLevelRef.current;
      if (nextState === prevState && !levelChanged) return;
      const rampSec = levelChanged ? 0.1 : duckRampSec(prevState, nextState);
      ambientDuckStateRef.current = nextState;
      ambientLastLevelRef.current = ambienceLevel;
      const now = ctx.currentTime;
      slot.gain.gain.cancelScheduledValues(now);
      slot.gain.gain.setValueAtTime(slot.gain.gain.value, now);
      slot.gain.gain.linearRampToValueAtTime(ambienceLevel * duckRatio(nextState), now + rampSec);
    }

    /** Re-scales the transition FX that's playing right now when the FX slider moves. */
    function applyFxLevel() {
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      const fxLevel = useStore.getState().fxLevel;
      fxLiveRef.current.forEach((live) => {
        live.gain.gain.cancelScheduledValues(ctx.currentTime);
        live.gain.gain.setValueAtTime(scaledFxGain(live.base, fxLevel), ctx.currentTime);
      });
    }

    /** Called every tick (same 500ms cadence as tryAutoTransition/tryAmbience): starts the ambient layer when Spooky Music is active and it isn't running yet (e.g. the FX library was still loading when the playlist first activated), stops it when the playlist is no longer active, re-ducks it, picks a fresh loop for each new track, and crossfades into another loop shortly before the current one ends. */
    function tryHalloweenAmbientLayer() {
      const isSpooky = useStore.getState().activePlaylistTheme === "spooky";
      if (!isSpooky) {
        // Switched away from Spooky Music (or never in it): no Halloween loop, effect or overlay keeps sounding or stays loaded.
        stopAmbientLayer(HALLOWEEN_STOP_FADE_SEC, true);
        fadeOutHalloweenFx(HALLOWEEN_STOP_FADE_SEC);
        return;
      }
      // Song Sync Mode (TRANSITION_FX_ENABLED off): the loop pauses when a crossfade begins and stays paused until the
      // new track is fully playing, so a crossfade is only the two songs.
      if (!TRANSITION_FX_ENABLED) {
        if (crossfadeActive()) {
          ambientResumeAfterRef.current = Date.now() + AMBIENT_RESUME_SETTLE_MS;
          stopAmbientLayer();
          return;
        }
        if (Date.now() < ambientResumeAfterRef.current) return;
      }
      if (!ambientRunningRef.current) {
        startAmbientLayer();
        return;
      }
      applyAmbientDuck();
      if (ambientCrossfadingRef.current) return;

      // A new track started: pick (once) the loop that suits it, never
      // repeating the one that just played, and crossfade into it.
      const trackId = useStore.getState().currentTrack?.id ?? null;
      if (trackId && trackId !== ambientLastTrackIdRef.current && !ambientBusyRef.current) {
        ambientLastTrackIdRef.current = trackId;
        ambientBusyRef.current = true;
        void chooseAmbientLoop(ambientCurrentFxIdRef.current).then((fx) => {
          ambientBusyRef.current = false;
          if (
            !fx ||
            useStore.getState().currentTrack?.id !== trackId || // stale: the track moved on, the next tick re-picks
            fx.id === ambientCurrentFxIdRef.current ||
            !ambientRunningRef.current ||
            ambientCrossfadingRef.current
          ) {
            return;
          }
          crossfadeAmbientTo(fx, AMBIENT_FADE_SEC);
        });
        return;
      }

      const activeKey = activeAmbientSlotRef.current;
      const active = ambientSlotsRef.current[activeKey];
      if (!active || !Number.isFinite(active.el.duration) || active.el.duration <= 0) return;
      const remaining = active.el.duration - active.el.currentTime;
      if (remaining > AMBIENT_CROSSFADE_LEAD_SEC) return;

      const nextFx = pickAmbientBackgroundFx(ambientCurrentFxIdRef.current);
      if (!nextFx) return; // nothing to crossfade into — current loop just plays out and stops naturally
      crossfadeAmbientTo(nextFx, Math.max(0.2, remaining));
    }

    /** Nothing queued to transition into — instead of an abrupt stop, fade the active deck's gain to 0 so it reaches silence right as the track naturally ends. Recomputing from the current gain value every tick (rather than a one-shot scheduled ramp) keeps this self-correcting if the check re-fires before the fade completes. */
    function fadeOutIfEnding(activeEl: HTMLAudioElement, duration: number, currentTime: number) {
      const remaining = duration - currentTime;
      if (remaining > TRACK_FADE_OUT_SEC) return;
      const ctx = audioCtxRef.current;
      const nodes = deckNodesRef.current[activeDeckRef.current];
      if (!ctx || !nodes) return;
      const now = ctx.currentTime;
      nodes.gain.gain.cancelScheduledValues(now);
      nodes.gain.gain.setValueAtTime(nodes.gain.gain.value, now);
      nodes.gain.gain.linearRampToValueAtTime(0, now + Math.max(0.05, remaining));
    }

    /**
     * Cross-source hand-off (local -> YouTube or YouTube -> local): the two
     * playback engines never share an audio graph, so there's no overlapping
     * blend to run — instead the outgoing local deck fades to silence over
     * `windowSec` (the same window a normal transition would use) and the
     * queue advances once that fade completes. Still never an abrupt cut,
     * just not a true overlapping crossfade — that remains a stretch goal.
     */
    function fadeThenAdvance(windowSec: number) {
      if (crossSourceFadeTimeoutRef.current != null) return; // already fading out
      const ctx = audioCtxRef.current;
      const nodes = deckNodesRef.current[activeDeckRef.current];
      if (ctx && nodes) {
        const now = ctx.currentTime;
        nodes.gain.gain.cancelScheduledValues(now);
        nodes.gain.gain.setValueAtTime(nodes.gain.gain.value, now);
        nodes.gain.gain.linearRampToValueAtTime(0, now + Math.max(0.05, windowSec));
      }
      crossSourceFadeTimeoutRef.current = setTimeout(() => {
        crossSourceFadeTimeoutRef.current = null;
        useStore.getState().next();
      }, Math.max(50, windowSec * 1000));
    }

    // ---- Sound-insert transitions (lib/insertTransition.ts): for two songs too far apart to morph, the DJ picks a spinback, riser or echo wash and the Audio Engineer times, levels and EQs it ----

    function newInsertJob(pair: string, manual: boolean, fallback: (() => void) | null = null): InsertJob {
      return { pair, manual, fallback, status: "idle", missed: false, cut: null, entrySec: null, ready: null };
    }

    /** The transition sounds the coming mix may use, by style; null when it gets no insert (see insertsAllowed) or there is nothing to play (none in the library, FX slider at zero). */
    function insertSoundsNow(state: ReturnType<typeof useStore.getState>) {
      const currentId = state.currentTrack?.id;
      const nextId = state.queue[0]?.id;
      if (!currentId || !nextId || !(state.fxLevel > 0)) return null;
      const allowed = insertsAllowed({
        songSyncEnabled: SONG_SYNC_ENABLED,
        songSyncAuto: state.songSyncAuto,
        songSyncInserts: state.songSyncInserts,
        forcedTransitionId: state.forcedTransitionId,
        rerolledTransitionIds: state.rerolledTransitionIds,
        genreOwnsPair: genrePlanSkipsSongSync(GENRE_TRANSITIONS_ENABLED, state.genrePlan, currentId, nextId),
      });
      if (!allowed) return null;
      const sounds = insertSoundsByStyle(getEligibleFX(state.fxLibrary, state.activePlaylistTheme === "spooky"));
      return INSERT_STYLES.some((style) => sounds[style].length > 0) ? sounds : null;
    }

    /** The sound this pair is to be mixed with (lib/insertTransition.ts pairInsert), or null for none. */
    function pairInsertFor(track: Track, nextTrack: Track) {
      return pairInsert({ tags: track.tags, analysis: getAnalysis(track.id) }, { tags: nextTrack.tags, analysis: getAnalysis(nextTrack.id) });
    }

    /** The same, but null too when inserts are switched off or there is no sound of the kind it calls for: the one test for "this pair gets a sound now". */
    function playableInsert(state: ReturnType<typeof useStore.getState>, track: Track, nextTrack: Track) {
      const sounds = insertSoundsNow(state);
      const pairing = sounds ? pairInsertFor(track, nextTrack) : null;
      return sounds && pairing && hasSoundFor(pairing, sounds) ? pairing : null;
    }

    /** This pair gets no insert: the ordinary transition takes it (at once, when Mix Now asked). */
    function giveUpInsert(job: InsertJob): false {
      job.status = "off";
      job.ready = null;
      useStore.getState().setInsertNote(null);
      useStore.getState().setInsertMixPending(false);
      const fallback = job.fallback;
      job.fallback = null;
      fallback?.();
      return false;
    }

    /** A song's level through time, to measure how loud it is where the mix happens. Only the profile is kept, not the audio. Null when it can't be read: the engineer then uses a usual level. */
    function readLevels(ctx: AudioContext, url: string): Promise<LevelProfile | null> {
      const kept = insertLevelsRef.current;
      const existing = kept.get(url);
      if (existing) return existing;
      const reading = (async () => {
        const cached = mashupBufferCacheRef.current.get(url);
        let audio: AudioBuffer | null = cached ?? null;
        if (!audio) {
          const res = await fetch(url);
          audio = res.ok ? await ctx.decodeAudioData(await res.arrayBuffer()) : null;
        }
        return audio ? levelProfile(audio.getChannelData(0), audio.sampleRate) : null;
      })().catch(() => null);
      kept.set(url, reading);
      for (const old of kept.keys()) {
        if (kept.size <= INSERT_LEVELS_KEPT) break;
        kept.delete(old);
      }
      void reading.then((profile) => {
        if (!profile && kept.get(url) === reading) kept.delete(url);
      });
      return reading;
    }

    /** Moves the silent, preloaded next song to just ahead of where it will be joined, so that stretch is fetched before the mix needs it. */
    function readyIncomingForInsert(nextTrack: LocalTrack, entrySec: number) {
      const from = Math.max(0, entrySec - PREROLL_SEC);
      const incoming = incomingStateFor(nextTrack, from);
      if (incoming && needsEntrySeek(incoming.state, incoming.el.currentTime)) {
        try {
          incoming.el.currentTime = from;
        } catch {
          // not seekable yet: the next tick tries again
        }
      }
      return incoming;
    }

    async function prepareInsert(job: InsertJob, track: LocalTrack, nextTrack: LocalTrack) {
      const stale = () => insertRef.current !== job || job.status !== "preparing";
      try {
        const ctx = audioCtxRef.current;
        const state = useStore.getState();
        const sounds = insertSoundsNow(state);
        const cut = job.cut;
        const pairing = pairInsertFor(track, nextTrack);
        if (!ctx || !sounds || !cut || !pairing) {
          giveUpInsert(job);
          return;
        }
        const from = getAnalysis(track.id);
        const to = getAnalysis(nextTrack.id);
        const entry = pickEntry(to, nextTrack.durationSec);
        const choice = chooseInsert({
          sounds,
          bpmFrom: from.bpm,
          bpmTo: to.bpm,
          cut,
          entry,
          energyAtCut: energyBefore(from, track.durationSec, cut.sec),
          memory: insertMemoryRef.current,
          quick: job.manual,
          only: pairing.only,
        });
        if (!choice) {
          giveUpInsert(job);
          return;
        }
        job.entrySec = entryFor(choice.style, entry);
        const [buffer, fromLevels, toLevels] = await Promise.all([
          decodeSpookyFx(ctx, choice.sound.sourceUrl),
          readLevels(ctx, playUrl(track)),
          readLevels(ctx, playUrl(nextTrack)),
        ]);
        if (stale()) return;
        const level = (profile: LevelProfile | null, a: number, b: number) => (profile ? profileLevel(profile, a, b) : 0);
        const landing = entry.dropSec ?? entry.startSec;
        const plan = engineerInsert({
          style: choice.style,
          cut,
          entry,
          bpmFrom: from.bpm,
          bpmTo: to.bpm,
          shape: measureSound(buffer.getChannelData(0), buffer.sampleRate),
          levelOut: level(fromLevels, cut.sec - (8 * 4 * 60) / from.bpm, cut.sec),
          levelIn: level(toLevels, landing, landing + 12),
          levelInBuild: level(toLevels, entry.washSec, landing),
        });
        const text = describeInsert({ plan, soundName: choice.sound.name, why: pairing.why ?? choice.why, lead: pairing.lead, bpmFrom: from.bpm, bpmTo: to.bpm });
        job.ready = { plan, buffer, soundId: choice.sound.id, style: choice.style, ...text };
        job.status = "ready";
        useStore.getState().setInsertNote(text.full);
      } catch (err) {
        console.warn("Sound-insert transition could not be prepared:", err);
        if (!stale()) giveUpInsert(job);
      }
    }

    /**
     * Runs on the 500 ms tick. True while a sound insert owns the playing song's exit (lining up, waiting for its line, or starting), so the ordinary
     * triggers stay out of the way; false for a pair that is to morph and fade, or one it can't serve.
     */
    function tryInsert(track: LocalTrack, nextTrack: LocalTrack, currentTime: number, duration: number): boolean {
      const state = useStore.getState();
      const pair = `${track.id}>${nextTrack.id}`;
      if (insertRef.current && insertRef.current.pair !== pair) dropInsert();
      // with Auto-DJ off only a Mix Now lines one up, and that job has just been dropped with its pair
      if (!insertRef.current && !state.autoDjEnabled) return false;
      const from = getAnalysis(track.id);
      const pairing = playableInsert(state, track, nextTrack);
      if (!pairing) {
        // a Mix Now that was lining up still mixes, the ordinary way
        if (insertRef.current?.manual && insertRef.current.status !== "off") giveUpInsert(insertRef.current);
        if (insertRef.current) dropInsert();
        return false;
      }
      const job = (insertRef.current ??= newInsertJob(pair, false));
      if (job.status === "off") return false;
      // A performance that was cancelled by a pause starts over from the next good line. (A seek drops the job altogether.)
      if (job.status === "performing") {
        job.status = "idle";
        job.ready = null;
        job.missed = true;
      }
      if (job.status === "idle") {
        const cut = pickCut({
          analysis: from,
          durationSec: duration,
          notBeforeSec: currentTime + (!job.manual ? INSERT_MIN_LEAD_SEC : pairing.only === "riser" ? INSERT_MANUAL_RISER_LEAD_SEC : INSERT_MANUAL_LEAD_SEC),
          voice: state.trackVoiceMaps[track.id],
          soonest: job.manual || job.missed,
        });
        if (!cut) return giveUpInsert(job);
        job.cut = cut;
        job.status = "waiting";
        state.setInsertNote(`${pairing.lead ?? "Too far apart to morph."} The DJ and Audio Engineer are lining up a sound mix into "${nextTrack.title}".`);
      }
      const cut = job.cut;
      if (!cut) return giveUpInsert(job);
      const left = cut.sec - currentTime;
      if (job.status === "waiting") {
        if (left > INSERT_PREP_AHEAD_SEC) return true;
        job.status = "preparing";
        void prepareInsert(job, track, nextTrack);
        return true;
      }
      const incoming = job.entrySec != null ? readyIncomingForInsert(nextTrack, job.entrySec) : null;
      const ready = job.ready;
      if (job.status === "preparing" || !ready) {
        // Mix Now asked for a mix soon: if its line arrives before the sound is ready, the ordinary mix runs instead
        const tooLate = job.manual ? left < ARM_MARGIN_SEC : duration - currentTime < INSERT_LAST_CHANCE_SEC;
        return tooLate ? giveUpInsert(job) : true;
      }
      // the pair now calls for another style (a song's pace was changed): line it up again
      if (pairing.only && ready.style !== pairing.only) {
        job.status = "idle";
        job.ready = null;
        return true;
      }
      if (left > ready.plan.armSec) return true;
      // Too late for this line (a throttled tab, or the next song still loading): take another, or for Mix Now mix the ordinary way.
      if (left < ready.plan.armSec - ARM_MARGIN_SEC + 0.1 || (incoming && !incomingIsReady(incoming.state) && incomingIsLoading(incoming.state))) {
        if (job.manual) return giveUpInsert(job);
        job.status = "idle";
        job.ready = null;
        job.missed = true;
        return duration - currentTime < INSERT_LAST_CHANCE_SEC ? giveUpInsert(job) : true;
      }
      startInsert(job, nextTrack);
      return true;
    }

    /** The performance: both decks' moves and the sound are written on the audio clock around the cut, and a short tick brings the next song's deck in on its entry point and hands the queue over. */
    function startInsert(job: InsertJob, nextTrack: LocalTrack) {
      const ready = job.ready;
      const ctx = audioCtxRef.current;
      const masterGain = masterGainRef.current;
      const fromDeckId = activeDeckRef.current;
      const toDeckId: DeckId = fromDeckId === "A" ? "B" : "A";
      const fromEl = deckEl(fromDeckId);
      const toEl = deckEl(toDeckId);
      const fromNodes = deckNodesRef.current[fromDeckId];
      const toNodes = deckNodesRef.current[toDeckId];
      if (!ready || !ctx || !masterGain || !fromEl || !toEl || !fromNodes || !toNodes || transitionRef.current) return;
      const { plan, buffer } = ready;

      attachIncomingSource(toEl, toDeckId, nextTrack);
      toEl.pause();
      toEl.playbackRate = 1;
      const now = ctx.currentTime;
      const cutCtx = now + (plan.cut.sec - fromEl.currentTime) / (fromEl.playbackRate || 1);
      applyInsert(
        {
          out: {
            gain: fromNodes.gain.gain,
            bassDb: fromNodes.lowShelf.gain,
            highpassHz: fromNodes.filter.frequency,
            delaySend: fromNodes.delaySend.gain,
            delayTime: fromNodes.delay.delayTime,
            feedback: fromNodes.delayFeedback.gain,
          },
          in: { gain: toNodes.gain.gain, bassDb: toNodes.lowShelf.gain },
        },
        plan,
        cutCtx,
        now
      );
      // after its cutoff has been set, so switching it on is not heard
      if (plan.out.highpassHz.length > 0) fromNodes.filter.type = "highpass";

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "allpass";
      const gain = ctx.createGain();
      source.connect(filter);
      filter.connect(gain);
      gain.connect(masterGain);
      const level = plan.sound.gain * (clampFxLevel(useStore.getState().fxLevel) / FX_DEFAULT_LEVEL);
      const soundAt = Math.max(now, cutCtx + plan.sound.atSec);
      const late = soundAt - (cutCtx + plan.sound.atSec);
      const playSec = Math.max(0.05, plan.sound.playSec - late);
      gain.gain.setValueAtTime(level, soundAt);
      gain.gain.setValueAtTime(level, soundAt + Math.max(0, playSec - plan.sound.fadeOutSec));
      gain.gain.linearRampToValueAtTime(0, soundAt + playSec);
      source.start(soundAt, plan.sound.offsetSec + late, playSec + 0.02);

      useStore.getState().setForcedTransitionId(null);
      useStore.getState().clearRerolledTransitionIds();
      // kept to hand back if a pause cancels the performance before the cut: a style that was never heard doesn't count as the last one
      const memoryBefore = insertMemoryRef.current;
      insertMemoryRef.current = rememberInsert(insertMemoryRef.current, ready.style, ready.soundId);
      job.status = "performing";
      job.manual = false;
      job.fallback = null;
      useStore.getState().setInsertMixPending(false);

      const transition: ActiveTransition = {
        fromDeckId,
        toDeckId,
        startTime: performance.now(),
        durationMs: Math.max(1, cutCtx - now + plan.endSec) * 1000,
        tempoSync: false,
        tempoRatioStart: 1,
        effect: "insert",
        category: "effects",
        tickIntervalId: null,
        overlayNodes: { source, gain, filter },
        fxOverlayNodes: null,
      };
      transitionRef.current = transition;
      useStore.getState().setIsTransitioning(true);
      useStore.getState().setActiveTransitionRationale(ready.full);
      useStore.getState().setActiveTransitionShortWhy(ready.short);

      let started = false;
      let moved = false;
      let lastTickCtx = ctx.currentTime;
      const openCtx = cutCtx + plan.in.openSec;
      const finish = () => {
        if (transition.tickIntervalId != null) clearInterval(transition.tickIntervalId);
        toEl.playbackRate = 1;
        dropInsert();
        completeTransition(transition);
      };
      const tick = () => {
        if (transitionRef.current !== transition) {
          if (transition.tickIntervalId != null) clearInterval(transition.tickIntervalId);
          return;
        }
        const sinceCut = ctx.currentTime - cutCtx;
        const steady = !document.hidden && ctx.currentTime - lastTickCtx < INSERT_STEADY_TICK_SEC;
        lastTickCtx = ctx.currentTime;
        if (!useStore.getState().isPlaying) {
          // Paused: before the cut the playing song is given back untouched; after it the next song is already the one playing.
          // (a background tab looks only about once a second, so the clock alone can say the cut has passed when the playing song never reached it)
          if (sinceCut < 0 || fromEl.currentTime < plan.cut.sec - 0.1) {
            insertMemoryRef.current = memoryBefore;
            cancelTransition();
          } else {
            stopOverlayNodes(transition.overlayNodes);
            toEl.pause();
            // not heard yet: it waits on its entry point
            if (ctx.currentTime < openCtx) toEl.currentTime = plan.in.entrySec;
            // at its own level, so it is there whenever play is pressed
            resetDeckNodes(toDeckId, 1);
            finish();
            useStore.setState({ isPlaying: false });
          }
          return;
        }
        const untilOpen = openCtx - ctx.currentTime;
        if (!started && untilOpen <= plan.in.preRollSec) {
          toEl.currentTime = Math.max(0, plan.in.entrySec - Math.max(0, untilOpen));
          toEl.play().catch(() => {});
          started = true;
        } else if (started && toEl.paused && !toEl.ended) {
          toEl.play().catch(() => {});
        } else if (started && untilOpen > 0 && untilOpen <= plan.in.preRollSec - 0.2 && !toEl.seeking && toEl.readyState >= 2) {
          // still silent, so putting it exactly on its mark is not heard
          const error = toEl.currentTime - (plan.in.entrySec - untilOpen);
          if (!moved && Math.abs(error) > PREROLL_SEEK_SEC && untilOpen > 0.5) {
            toEl.currentTime = Math.max(0, toEl.currentTime - error);
            moved = true;
          } else toEl.playbackRate = prerollRate(error, untilOpen, steady);
        } else if (untilOpen <= 0 && toEl.playbackRate !== 1) {
          toEl.playbackRate = 1;
        }
        if (sinceCut >= plan.endSec) finish();
      };
      transition.tickIntervalId = setInterval(tick, INSERT_TICK_MS);
      tick();
    }

    function tryAutoTransition() {
      if (transitionRef.current || mashupRef.current || loopRef.current || backspinRef.current) return;
      if (songSyncRef.current || songSyncStartingRef.current) return; // a Song Sync morph owns the exit
      if (vocalMashupPrepRef.current) return; // the vocal mashup is preparing its buffers or waiting for the bar line
      const state = useStore.getState();
      const track = state.currentTrack;
      if (!track) return;
      if (track.source !== "local") return; // owned by YouTubeDeckStage
      const activeEl = deckEl(activeDeckRef.current);
      if (!activeEl) return;
      const duration = activeEl.duration;
      if (!duration || !Number.isFinite(duration)) return;
      // While a pre-transition tempo ramp is running, the deck's own <audio>
      // element is paused (the buffer-voice is carrying playback instead),
      // so its currentTime is frozen — use the ramp's own running estimate
      // of track position instead, or every timing trigger below would stop
      // advancing for the whole ramp window.
      const activeRamp =
        tempoRampRef.current?.deckId === activeDeckRef.current ? tempoRampRef.current : null;
      const currentTime = activeRamp
        ? activeRamp.entryTrackTimeSec + activeRamp.trackTimeElapsedSec
        : activeEl.currentTime;

      const nextTrack = state.queue[0];
      if (!nextTrack) {
        if (insertRef.current) dropInsert();
        fadeOutIfEnding(activeEl, duration, currentTime);
        return;
      }

      // A pair too far apart to morph is mixed with a sound insert (Auto-DJ, or a Mix Now that asked for it).
      if (nextTrack.source === "local" && !activeRamp && (state.autoDjEnabled || insertRef.current?.manual)) {
        if (tryInsert(track, nextTrack, currentTime, duration)) return;
        if (transitionRef.current) return; // a Mix Now that fell back has just started the ordinary mix
      } else if (insertRef.current) {
        dropInsert();
      }

      if (!state.autoDjEnabled) {
        const plan = planSimpleFade(AUTO_DJ_OFF_FADE_SEC);
        const clampedWindow = Math.min(plan.windowSec, duration / 2);
        const plainLeadSec = nextTrack.source === "local" && incomingPending(nextTrack, 0) ? NATURAL_END_HOLD_LEAD_SEC : 0;
        if (duration - currentTime <= clampedWindow + plainLeadSec) {
          if (nextTrack.source !== "local") {
            fadeThenAdvance(clampedWindow);
          } else {
            if (holdForIncoming(nextTrack, clampedWindow, duration - currentTime, 0)) return;
            startTransition(nextTrack, { ...plan, windowSec: clampedWindow });
          }
        } else {
          incomingHoldSinceRef.current = null;
        }
        return;
      }

      const currentAnalysis = getAnalysis(track.id);

      // Song Sync Mode with Auto on: the exit is the morph. Once its lead (the morph plus the crossfade) is all that is
      // left before the mix-out point it starts, waiting out a drop for up to two bars; before that, nothing else
      // fires, so the ordinary triggers don't cut in. A pair with nothing to morph (no trusted tempo, too far apart),
      // or one whose morph couldn't start, falls through to the ordinary transition, as does a transition the user
      // pinned for this mix.
      // Both songs must have been analysed before the pair is judged: until then getAnalysis() hands back the empty
      // fallback (no trusted tempo), which would read as "nothing to morph" and, being remembered per pair, rule the
      // morph out for good before the next song's tempo had even been read.
      const analysesReadyForSync = analysesStored(state.trackAnalysis, [track.id, nextTrack.id]);
      if (SONG_SYNC_ENABLED && state.songSyncAuto && analysesReadyForSync && nextTrack.source === "local" && !state.forcedTransitionId && !genrePlanSkipsSongSync(GENRE_TRANSITIONS_ENABLED, state.genrePlan, track.id, nextTrack.id)) {
        const pair = `${track.id}>${nextTrack.id}`;
        if (songSyncTriedRef.current !== pair) {
          const nextAnalysisForSync = getAnalysis(nextTrack.id);
          const cacheKey = `${pair}:${currentAnalysis.bpm}:${nextAnalysisForSync.bpm}:${currentAnalysis.camelotKey}:${nextAnalysisForSync.camelotKey}`;
          if (songSyncPlanCacheRef.current?.key !== cacheKey) {
            const report = buildSyncReport({
              current: { track, analysis: currentAnalysis },
              next: { track: nextTrack, analysis: nextAnalysisForSync },
            });
            const planned = planSongSync(report);
            songSyncPlanCacheRef.current = { key: cacheKey, plan: planned.ok ? planned.plan : null };
          }
          const syncPlan = songSyncPlanCacheRef.current.plan;
          if (!syncPlan) {
            songSyncTriedRef.current = pair; // nothing to morph for this pair: the ordinary transition below
          } else {
            const decision = songSyncTrigger({
              beatsUntilMixOut: beatsUntilMixOut(currentTime, duration, currentAnalysis.bpm),
              morphBars: syncPlan.morphBars,
              section: sectionLabelAt(currentAnalysis.songMap, currentTime),
            });
            if (decision === "wait") return;
            songSyncTriedRef.current = pair;
            void startSongSync(nextTrack);
            return;
          }
        }
      }

      // Opportunistic matched mashup: a rarer, bigger "special moment" than
      // a normal transition, so it's checked first (and takes over the
      // whole tick if triggered) rather than folded into planTransition's
      // own scoring. Needs a longer runway than a normal transition window
      // — it only fires once there's just enough of the current track left
      // for the whole planned overlap to actually fit before the file ends.
      if (
        state.mashupEnabled &&
        analysesReadyForSync && // the plan is made once per pair and remembered, so not from the empty fallback of a song not yet read
        nextTrack.source === "local" &&
        !mashupRef.current &&
        !mashupStartingRef.current &&
        !tempoRampRef.current
      ) {
        const cooldownOk =
          mashupLastAtRef.current == null || Date.now() - mashupLastAtRef.current >= MASHUP_COOLDOWN_SEC * 1000;
        if (cooldownOk) {
          const pairKey = `${track.id}>${nextTrack.id}`;
          if (mashupPlanCacheRef.current?.pairKey !== pairKey) {
            const plan = planMashup(
              { track, analysis: currentAnalysis },
              { track: nextTrack, analysis: getAnalysis(nextTrack.id) },
              state.quantizeEnabled
            );
            mashupPlanCacheRef.current = { pairKey, plan };
          }
          const mashupPlan = mashupPlanCacheRef.current.plan;
          if (mashupPlan && duration - currentTime <= mashupPlan.durationSec) {
            void startMashup(nextTrack, mashupPlan);
            return;
          }
        }
      }

      const nextAnalysis = getAnalysis(nextTrack.id);

      // Vocal mashup: the singing in the playing track is over (its voice map says so) and the next track's vocal
      // has been separated, so lay that vocal over the outgoing instrumental instead of an ordinary transition.
      // One attempt per pair; if it can't start (not decoded in time, no room left) the normal triggers carry on.
      if (
        VOCAL_MASHUP_ENABLED &&
        state.mashupEnabled &&
        nextTrack.source === "local" &&
        !tempoRampRef.current &&
        !tempoRampStartingRef.current
      ) {
        const vocalUrl = state.stemAvailability[nextTrack.id];
        const voicesOverAt = voiceCutoffSec(state.trackVoiceMaps[track.id], duration);
        const pair = `${track.id}>${nextTrack.id}`;
        // The preparing guard holds the normal exit back, so only raise it when a mashup would still fit AFTER the
        // longest the preparation can take; otherwise the normal transition must keep its timing.
        const roomForMashup = () =>
          voicesOverAt != null &&
          planVocalMashup({
            current: { track, analysis: currentAnalysis },
            next: { track: nextTrack, analysis: nextAnalysis },
            currentTimeSec: currentTime + VOCAL_MASHUP_PREP_TIMEOUT_MS / 1000,
            currentDurationSec: duration,
            voiceCutoffSec: voicesOverAt,
            nextFirstVoiceSec: null,
          }) != null;
        if (
          vocalUrl &&
          voicesOverAt != null &&
          currentTime >= voicesOverAt &&
          !state.forcedTransitionId && // a transition the user pinned for this mix is theirs to have
          vocalMashupTriedRef.current !== pair &&
          mashupBufferCacheRef.current.get(vocalUrl) &&
          roomForMashup() &&
          isVocalMashupPair({ track, analysis: currentAnalysis }, { track: nextTrack, analysis: nextAnalysis })
        ) {
          vocalMashupTriedRef.current = pair;
          void startVocalMashup(nextTrack, vocalUrl);
          return;
        }
      }

      const plan = planTransition(
        planArgsFromState(
          state,
          useDjWeights.getState().categoryWeights,
          { track, analysis: currentAnalysis },
          { track: nextTrack, analysis: nextAnalysis },
          { currentElapsedSec: currentTime }
        )
      );
      const clampedWindow = Math.min(
        plan.windowSec,
        duration / 2,
        Math.max(1, nextTrack.durationSec - plan.incomingEntryOffsetSec)
      );
      // Five independent triggers, any one of which starts the transition:
      // - near the natural end of the file (the classic case)
      // - a hard ceiling on active playback time, so a track never rides
      //   past MAX_ACTIVE_PLAY_SEC regardless of how long the file is
      // - Double Drop: the outgoing track's own drop is imminent, timed so
      //   the window finishes right as it hits (only meaningful when a
      //   drop-category transition was actually chosen — otherwise a
      //   detected drop is just incidental data, not a cue to act on)
      // - Breakdown Mixing: the outgoing track's low-energy breakdown is
      //   imminent — an opportunistic early mix since there's less to
      //   clash with, for whichever transition style got chosen
      // - Voices done: the audio engineer's voice map (lib/voiceMap.ts) says the
      //   singing ended and VOICE_SILENCE_CUT_SEC have passed with nobody
      //   singing again — measured from the LAST voice in the track, so an
      //   instrumental break mid-song is left alone. Only for tracks that
      //   have voice data, and only when the "move on" setting is on.
      // Double Drop and Breakdown Mixing are gated behind MIN_ACTIVE_PLAY_SEC
      // (a floor, not a ceiling) — they're the two *opportunistic* triggers
      // that could otherwise fire well before a track's had any real airtime.
      // A song that is still being fetched moves the natural-end start earlier by the hold's room (see NATURAL_END_HOLD_LEAD_SEC); a ready one starts at the usual moment.
      const naturalEndLeadSec = nextTrack.source === "local" && incomingPending(nextTrack, plan.incomingEntryOffsetSec) ? NATURAL_END_HOLD_LEAD_SEC : 0;
      const nearNaturalEnd = duration - currentTime <= clampedWindow + naturalEndLeadSec;
      const pastActiveCap = currentTime >= MAX_ACTIVE_PLAY_SEC - clampedWindow;
      const voiceCutoffAtSec =
        STEM_FEATURES_ENABLED && state.voiceCut.enabled ? voiceCutoffSec(state.trackVoiceMaps[track.id], duration) : null;
      const voicesDone = voiceCutoffAtSec != null && currentTime >= voiceCutoffAtSec;
      const pastMinFloor = currentTime >= MIN_ACTIVE_PLAY_SEC;
      // Prefers the outgoing track's own *next upcoming* Hot Cue drop (Cue 4
      // if it hasn't happened yet, else Cue 6) over the single best-effort
      // dropAtSec — same "confirmed cue beats a guess" preference as the
      // incoming-track entry offset in mix-engine.ts's planTransition.
      const currentDropTargetSec =
        upcomingDropCueAtSec(resolveHotCues(track, currentAnalysis), currentTime) ?? currentAnalysis.dropAtSec;
      const dropAligned =
        pastMinFloor &&
        plan.category === "drop" &&
        currentDropTargetSec != null &&
        currentTime >= currentDropTargetSec - clampedWindow &&
        currentTime < currentDropTargetSec + clampedWindow;
      const breakdownOpportunity =
        pastMinFloor &&
        plan.category !== "drop" &&
        currentAnalysis.breakdownAtSec != null &&
        currentTime >= currentAnalysis.breakdownAtSec - clampedWindow &&
        currentTime < currentAnalysis.breakdownAtSec + clampedWindow;

      const pairKey = `${track.id}>${nextTrack.id}`;
      // A Tempo Ramp pick gets an earlier, separate anticipation check: start
      // gliding the outgoing deck's tempo TEMPO_RAMP_PRE_WINDOW_SEC before
      // any of the normal triggers below would actually fire, so both decks
      // are already close in tempo by the time the real blend starts. Uses
      // the same four trigger shapes, just widened by that lead time.
      if (
        plan.category === "tempo-ramp" &&
        !tempoRampRef.current &&
        !tempoRampStartingRef.current &&
        tempoRampCompletedPairRef.current !== pairKey &&
        isTempoRampEligible(currentAnalysis, nextAnalysis)
      ) {
        const anticipationWindow = clampedWindow + TEMPO_RAMP_PRE_WINDOW_SEC;
        const nearNaturalEndSoon = duration - currentTime <= anticipationWindow;
        const pastActiveCapSoon = currentTime >= MAX_ACTIVE_PLAY_SEC - anticipationWindow;
        const pastMinFloorSoon = currentTime >= MIN_ACTIVE_PLAY_SEC - TEMPO_RAMP_PRE_WINDOW_SEC;
        const voicesDoneSoon = voiceCutoffAtSec != null && currentTime >= voiceCutoffAtSec - TEMPO_RAMP_PRE_WINDOW_SEC;
        const breakdownOpportunitySoon =
          pastMinFloorSoon &&
          currentAnalysis.breakdownAtSec != null &&
          currentTime >= currentAnalysis.breakdownAtSec - anticipationWindow &&
          currentTime < currentAnalysis.breakdownAtSec + anticipationWindow;
        if (nearNaturalEndSoon || pastActiveCapSoon || breakdownOpportunitySoon || voicesDoneSoon) {
          void startTempoRamp(track, nextTrack, currentAnalysis, nextAnalysis);
        }
      }

      if (nearNaturalEnd || pastActiveCap || dropAligned || breakdownOpportunity || voicesDone) {
        if (nextTrack.source !== "local") {
          fadeThenAdvance(clampedWindow);
          tempoRampCompletedPairRef.current = null;
          return;
        }
        // If the outgoing deck already glided to the incoming track's tempo
        // via startTempoRamp, the blend itself needs no further tempo
        // ramping — both decks are already matched, so this is just a
        // normal equal-power crossfade at native tempo on both sides.
        const finalPlan =
          tempoRampCompletedPairRef.current === pairKey
            ? { ...plan, windowSec: clampedWindow, tempoSync: true, tempoRatioStart: 1 }
            : { ...plan, windowSec: clampedWindow };
        // The next song should have been loaded ahead (preloadNextTrack): if the browser is still fetching it, wait a moment (while there is room) rather than fade into silence.
        // A start timed to the playing song's drop or breakdown (and nothing else) waits far less: a late start moves the two songs' drops apart.
        const alignedOnly = (dropAligned || breakdownOpportunity) && !nearNaturalEnd && !pastActiveCap && !voicesDone;
        if (holdForIncoming(nextTrack, clampedWindow, duration - currentTime, finalPlan.incomingEntryOffsetSec, alignedOnly ? ALIGNED_MAX_HOLD_MS : MAX_INCOMING_HOLD_MS)) return;
        applyLearningNudge(track, nextTrack, state, currentTime, finalPlan);
        startTransition(nextTrack, finalPlan);
        tempoRampCompletedPairRef.current = null;
      } else {
        // No trigger applies (any wait that began has ended without a start): the next wait gets its full time.
        incomingHoldSinceRef.current = null;
      }
    }

    // ---- Keeping the sound on (lib/backgroundAudio.ts) ----
    let audioStoppedSinceMs: number | null = null;
    let lastCheckWallMs = performance.now();
    let lastCheckAudioMs: number | null = null;
    let mutedSinceMs: number | null = null;
    const muteProbe = new Float32Array(256);

    /**
     * A deck's <audio> element the system paused (an interruption pauses it and nothing restarts it, so the app says
     * "playing" and is silent): play it again, unless a transition or move has taken the track over on purpose.
     */
    function restartPausedDeck() {
      const state = useStore.getState();
      const el = deckEl(activeDeckRef.current);
      if (!el || state.currentTrack?.source !== "local") return;
      const busy =
        transitionRef.current != null || mashupRef.current != null || loopRef.current != null || manualLoopRef.current != null ||
        backspinRef.current != null || tempoRampRef.current != null || reverseRef.current != null || songSyncRef.current != null ||
        songSyncStartingRef.current || tempoRampStartingRef.current || reverseStartingRef.current || mashupStartingRef.current ||
        vocalMashupPrepRef.current || (insertRef.current != null && insertRef.current.status !== "off") || crossSourceFadeTimeoutRef.current != null;
      if (!shouldRestartDeck({ wantPlaying: state.isPlaying, paused: el.paused, ended: el.ended, hasSource: el.getAttribute("src") != null, busy })) return;
      audioCtxRef.current?.resume().catch(() => {});
      el.play().catch(() => {});
    }

    /**
     * Wakes an audio context the OS stopped, and drops a Song Sync morph the stop left stranded. What counts as a stop
     * is decided by wakeVerdict from the two clocks: the audio clock (ctx.currentTime) against real time, so a page whose
     * main thread merely hung for a few seconds (the audio thread carried on) is not mistaken for a suspended context.
     *
     * It keeps waking a stopped context only for a while (RESUME_PATIENCE_MS): a call or another app that took the audio
     * is not something to fight, so past that the stop is treated as a pause and the user brings the music back. The page
     * being touched or returned to (`userBack`) is a reason to try again, so it starts that wait over instead.
     */
    function wakeAudioContext(userBack = false) {
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      const now = performance.now();
      const audioNowMs = ctx.currentTime * 1000;
      const wallDeltaMs = now - lastCheckWallMs;
      const audioDeltaMs = lastCheckAudioMs == null ? wallDeltaMs : audioNowMs - lastCheckAudioMs;
      lastCheckWallMs = now;
      lastCheckAudioMs = audioNowMs;
      const morph = songSyncRef.current;
      const verdict = wakeVerdict({
        contextState: ctx.state,
        wantPlaying: useStore.getState().isPlaying,
        stoppedForMs: audioStoppedSinceMs != null ? now - audioStoppedSinceMs : 0,
        wallDeltaMs,
        audioDeltaMs,
        morphActive: morph != null,
        crossfadeScheduled: morph?.crossfadeScheduled ?? false,
      });
      if (verdict.giveUp) {
        if (userBack) {
          audioStoppedSinceMs = now;
          ctx.resume().catch(() => {});
          return;
        }
        audioStoppedSinceMs = null;
        useStore.setState({ isPlaying: false });
        // Marked after the pause (any change of isPlaying clears the mark): when the audio comes back, the music does too.
        interruptedAtRef.current = Date.now();
        if (verdict.dropMorph) cancelSongSync();
        return;
      }
      if (verdict.resume) {
        audioStoppedSinceMs ??= now - Math.min(wallDeltaMs, 500);
        ctx.resume().catch(() => {});
        return;
      }
      const recovered = audioStoppedSinceMs != null;
      audioStoppedSinceMs = null;
      if (verdict.dropMorph) cancelSongSync();
      // The sound is back after a stop, or the page is being touched or returned to: an element the system paused starts again.
      if (recovered || userBack) restartPausedDeck();
    }

    /**
     * A playing deck whose gain sits at zero while nothing is fading it is a transition whose automation never finished
     * (for example a crossfade frozen with the audio context): the track "plays" in silence. Lifts it back to full.
     */
    function liftStuckMute() {
      const ctx = audioCtxRef.current;
      const state = useStore.getState();
      const nodes = deckNodesRef.current[activeDeckRef.current];
      const el = deckEl(activeDeckRef.current);
      const busy =
        transitionRef.current ||
        mashupRef.current ||
        loopRef.current ||
        backspinRef.current ||
        tempoRampRef.current ||
        reverseRef.current ||
        songSyncRef.current ||
        songSyncStartingRef.current ||
        vocalMashupPrepRef.current ||
        crossSourceFadeTimeoutRef.current != null;
      const fading =
        el != null &&
        Number.isFinite(el.duration) &&
        (el.currentTime < TRACK_FADE_IN_SEC + 1 || el.duration - el.currentTime < TRACK_FADE_OUT_SEC + 2);
      if (!ctx || ctx.state !== "running" || !nodes || !el || el.paused || !state.isPlaying || busy || fading || state.currentTrack?.source !== "local") {
        mutedSinceMs = null;
        return;
      }
      // The gain alone isn't trusted (AudioParam.value may report the last value set, not the automated one, on some
      // browsers): the deck's real output, off its metering tap, has to be silent too.
      const gain = nodes.gain.gain.value;
      nodes.meterAnalyser.getFloatTimeDomainData(muteProbe);
      const outputRms = rmsLevel(muteProbe);
      if (!looksMuted(gain, outputRms)) {
        mutedSinceMs = null;
        return;
      }
      const now = performance.now();
      mutedSinceMs ??= now;
      if (isStuckMuted({ gain, outputRms, mutedSinceMs, nowMs: now })) {
        mutedSinceMs = null;
        const at = ctx.currentTime;
        nodes.gain.gain.cancelScheduledValues(at);
        nodes.gain.gain.setValueAtTime(gain, at);
        nodes.gain.gain.linearRampToValueAtTime(1, at + 0.3);
      }
    }

    // Coming back to the page, or touching it, is the moment a browser that refused to restart the audio will allow it.
    const onWake = () => wakeAudioContext(true);
    // Returning to the app after a call also brings back music the app paused itself; merely touching the page does not.
    const onReturn = () => {
      wakeAudioContext(true);
      if (document.visibilityState === "visible") resumeAfterInterruption(interruptedAtRef);
    };
    // The lock screen's or a Bluetooth device's Play: answered inside the press, where the browser allows the sound to start.
    const onWakeAudio = () => {
      audioCtxRef.current?.resume().catch(() => {});
      restartPausedDeck();
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("pageshow", onReturn);
    window.addEventListener("focus", onReturn);
    window.addEventListener("pointerdown", onWake, true);
    window.addEventListener(WAKE_AUDIO_EVENT, onWakeAudio);
    const onSettleInterruption = () => {
      interruptedAtRef.current = null;
    };
    window.addEventListener(SETTLE_INTERRUPTION_EVENT, onSettleInterruption);

    const interval = setInterval(() => {
      if (useStore.getState().currentTrack?.source !== "local") return; // owned by YouTubeDeckStage
      wakeAudioContext();
      liftStuckMute();
      const activeEl = deckEl(activeDeckRef.current);
      if (activeEl) {
        // Same reasoning as tryAutoTransition's own currentTime read: the
        // deck's <audio> element is paused during a pre-transition tempo
        // ramp, so the displayed position needs the ramp's own running
        // estimate instead, or the progress bar would appear to freeze.
        const activeRamp =
          tempoRampRef.current?.deckId === activeDeckRef.current ? tempoRampRef.current : null;
        const activeSync = songSyncRef.current?.fromDeckId === activeDeckRef.current ? songSyncRef.current : null;
        useStore
          .getState()
          .setCurrentTime(
            activeSync
              ? songSyncPlayheadSec(activeSync)
              : activeRamp
                ? activeRamp.entryTrackTimeSec + activeRamp.trackTimeElapsedSec
                : activeEl.currentTime
          );
      }
      preloadNextTrack();
      tryAutoTransition();
      tryAmbience();
      trySpookyFxMoment();
      trySmartFx();
      tryAutoFx();
      tryHalloweenAmbientLayer();
    }, 500);

    const unsubscribe = useStore.subscribe((state, prevState) => {
      // Play or pause (the user's, or the lock screen's) settles the question: no automatic resume after that.
      if (state.isPlaying !== prevState.isPlaying) interruptedAtRef.current = null;
      // "Halloween Layers" sliders: apply to the live gain nodes right away
      // instead of waiting for the next 500ms tick.
      if (state.ambienceLevel !== prevState.ambienceLevel) applyAmbientDuck();
      if (state.fxLevel !== prevState.fxLevel) applyFxLevel();
      // Beat Jump — an instant, no-restart nudge on the active deck. Only
      // meaningful for a real, currently-analyzed local track; silently
      // no-ops otherwise (matches loop-roll's own "untrustworthy data just
      // skips it" posture for a live control that can't ask before firing).
      if (
        state.beatJumpForwardRequestId !== prevState.beatJumpForwardRequestId ||
        state.beatJumpBackRequestId !== prevState.beatJumpBackRequestId
      ) {
        const direction = state.beatJumpForwardRequestId !== prevState.beatJumpForwardRequestId ? 1 : -1;
        const el = deckEl(activeDeckRef.current);
        const trackId = state.currentTrack?.source === "local" ? state.currentTrack.id : null;
        const busy =
          transitionRef.current || mashupRef.current || loopRef.current || backspinRef.current ||
          tempoRampRef.current || reverseRef.current;
        if (el && trackId && !busy) {
          const analysis = getAnalysis(trackId);
          if (analysis.bpm > 0 && Number.isFinite(el.duration) && el.duration > 0) {
            const target = jumpBeats(el.currentTime, analysis.bpm, direction * BEAT_JUMP_COUNT, el.duration);
            el.currentTime = state.quantizeEnabled
              ? snapToBeatGrid(target, analysis.beatGridOffsetSec, analysis.bpm)
              : target;
          }
        }
      }

      // Vinyl Brake Stop, manually triggered — same mechanism the ambience
      // system already uses opportunistically, just exposed as a direct cue.
      if (
        state.backspinRequestId !== prevState.backspinRequestId &&
        state.currentTrack?.source === "local" &&
        !transitionRef.current &&
        !mashupRef.current &&
        !loopRef.current &&
        !tempoRampRef.current &&
        !reverseRef.current
      ) {
        triggerBackspin(activeDeckRef.current, MANUAL_BACKSPIN_WINDOW_SEC);
      }

      // Reverse Playback, manually triggered.
      if (
        state.reverseRequestId !== prevState.reverseRequestId &&
        state.currentTrack?.source === "local" &&
        !transitionRef.current &&
        !mashupRef.current &&
        !loopRef.current &&
        !backspinRef.current &&
        !tempoRampRef.current &&
        !reverseRef.current
      ) {
        void startReversePlayback(activeDeckRef.current, MANUAL_REVERSE_WINDOW_SEC);
      }

      // Manual Loop In/Out — real, indefinite loop control (not the
      // fixed-repeat Beat Repeat stutter). Loop In/Out both no-op while any
      // other mechanism (including an already-active manual loop) is
      // driving the deck; Exit Loop only needs a loop to actually release.
      const loopBusy =
        transitionRef.current ||
        mashupRef.current ||
        loopRef.current ||
        backspinRef.current ||
        tempoRampRef.current ||
        reverseRef.current ||
        manualLoopRef.current;
      if (state.loopInRequestId !== prevState.loopInRequestId && state.currentTrack?.source === "local" && !loopBusy) {
        setLoopIn(activeDeckRef.current);
      }
      if (state.loopOutRequestId !== prevState.loopOutRequestId && state.currentTrack?.source === "local" && !loopBusy) {
        setLoopOut(activeDeckRef.current);
      }
      if (state.loopExitRequestId !== prevState.loopExitRequestId) {
        releaseManualLoop();
      }

      // The SYNC button: morph into the next track now (works with Auto off, too). With Auto and Sound inserts on, labelled songs that aren't close
      // enough to fade get their sound instead; a second press while it lines up morphs anyway.
      if (SONG_SYNC_ENABLED && state.songSyncRequestId !== prevState.songSyncRequestId) {
        if (!transitionRef.current && !mashupRef.current) {
          const secondPress = insertRef.current?.manual && insertRef.current.status !== "off";
          if (insertRef.current) dropInsert();
          if (secondPress || !syncWithSound()) manualSongSync(null);
        }
      }

      if (state.mixNowRequestId === prevState.mixNowRequestId) return;
      if (transitionRef.current || mashupRef.current || songSyncRef.current || songSyncStartingRef.current) return;
      const track = state.currentTrack;
      const nextTrack = state.queue[0];
      if (!track || !nextTrack) return;
      if (track.source !== "local") return; // owned by YouTubeDeckStage
      if (nextTrack.source !== "local") {
        fadeThenAdvance(AUTO_DJ_OFF_FADE_SEC);
        return;
      }
      const activeEl = deckEl(activeDeckRef.current);
      const ordinaryMixNow = () => {
        const latest = useStore.getState();
        if (latest.currentTrack?.id !== track.id || latest.queue[0]?.id !== nextTrack.id) return;
        if (transitionRef.current || mashupRef.current || songSyncRef.current) return;
        const plan = planTransition(
          planArgsFromState(
            latest,
            useDjWeights.getState().categoryWeights,
            { track, analysis: getAnalysis(track.id) },
            { track: nextTrack, analysis: getAnalysis(nextTrack.id) },
            { currentElapsedSec: activeEl?.currentTime ?? null }
          )
        );
        applyLearningNudge(track, nextTrack, latest, activeEl?.currentTime ?? null, plan);
        startTransition(nextTrack, plan);
      };
      // What Mix Now does when no sound insert can be played: the Song Sync morph (Auto on; a pinned transition, or nothing to morph, keeps the ordinary mix), as it did before inserts.
      const mixWithoutInsert = () => {
        const now = useStore.getState();
        if (SONG_SYNC_ENABLED && now.songSyncAuto && !now.forcedTransitionId && !genrePlanSkipsSongSync(GENRE_TRANSITIONS_ENABLED, now.genrePlan, track.id, nextTrack.id)) {
          if (transitionRef.current || mashupRef.current || songSyncRef.current || songSyncStartingRef.current) return;
          manualSongSync(ordinaryMixNow);
        } else ordinaryMixNow();
      };
      // A pair too far apart to morph: Mix Now plays a sound insert on the next good line. A second press while it lines up takes the ordinary mix at once.
      const latestState = useStore.getState();
      if (insertRef.current?.manual && insertRef.current.status !== "off") {
        dropInsert();
        ordinaryMixNow();
        return;
      }
      // (while paused there is no line to wait for: the ordinary mix starts at once)
      if (activeEl && latestState.isPlaying && playableInsert(latestState, track, nextTrack)) {
        insertRef.current = newInsertJob(`${track.id}>${nextTrack.id}`, true, mixWithoutInsert);
        latestState.setInsertMixPending(true);
        if (tryInsert(track, nextTrack, activeEl.currentTime, activeEl.duration)) return;
        if (insertRef.current?.status === "off") return; // it gave up and has already run the mix that replaces it
      }
      mixWithoutInsert();
    });

    const elA = audioARef.current;
    const elB = audioBRef.current;
    const onEndedA = () => handleEnded("A");
    const onEndedB = () => handleEnded("B");
    elA?.addEventListener("ended", onEndedA);
    elB?.addEventListener("ended", onEndedB);
    const ambientSlots = ambientSlotsRef.current;
    const ambientPauseTimeouts = ambientPauseTimeoutsRef.current;

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("pageshow", onReturn);
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("pointerdown", onWake, true);
      window.removeEventListener(WAKE_AUDIO_EVENT, onWakeAudio);
      window.removeEventListener(SETTLE_INTERRUPTION_EVENT, onSettleInterruption);
      unsubscribe();
      if (transitionRef.current?.tickIntervalId != null) {
        clearInterval(transitionRef.current.tickIntervalId);
      }
      stopOverlayNodes(transitionRef.current?.overlayNodes ?? null);
      stopOverlayNodes(transitionRef.current?.fxOverlayNodes ?? null);
      transitionRef.current = null;
      (["A", "B"] as const).forEach((key) => {
        const pending = ambientPauseTimeouts[key];
        if (pending != null) clearTimeout(pending);
        try {
          ambientSlots[key]?.el.pause();
        } catch {
          // Already stopped — harmless.
        }
      });
      ambientRunningRef.current = false;
      ambientBusyRef.current = false;
      stopSpookyFx();
      clearFxLive();
      useStore.getState().setAmbienceActive(false);
      useStore.getState().setFxPlaying(false);
      if (mashupRef.current?.tickIntervalId != null) {
        clearInterval(mashupRef.current.tickIntervalId);
      }
      try {
        mashupRef.current?.voice.stop();
      } catch {
        // Already stopped — harmless.
      }
      mashupRef.current = null;
      if (loopRef.current?.tickIntervalId != null) {
        clearInterval(loopRef.current.tickIntervalId);
      }
      loopRef.current = null;
      if (backspinRef.current != null) {
        clearInterval(backspinRef.current.intervalId);
      }
      backspinRef.current = null;
      if (songSyncRef.current?.tickIntervalId != null) {
        clearInterval(songSyncRef.current.tickIntervalId);
      }
      try {
        songSyncRef.current?.voice.stop();
      } catch {
        // Already stopped — harmless.
      }
      songSyncRef.current = null;
      if (tempoRampRef.current?.tickIntervalId != null) {
        clearInterval(tempoRampRef.current.tickIntervalId);
      }
      try {
        tempoRampRef.current?.voice.stop();
      } catch {
        // Already stopped — harmless.
      }
      tempoRampRef.current = null;
      try {
        reverseRef.current?.source.stop();
      } catch {
        // Already stopped — harmless.
      }
      reverseRef.current = null;
      if (manualLoopRef.current?.tickIntervalId != null) {
        clearInterval(manualLoopRef.current.tickIntervalId);
      }
      manualLoopRef.current = null;
      if (crossSourceFadeTimeoutRef.current != null) {
        clearTimeout(crossSourceFadeTimeoutRef.current);
        crossSourceFadeTimeoutRef.current = null;
      }
      elA?.removeEventListener("ended", onEndedA);
      elB?.removeEventListener("ended", onEndedB);
    };
  }, [cancelLoop, cancelSongSync, cancelTempoRamp, cancelTransition, deckEl, dropInsert, resetDeckNodes, stopOverlayNodes, releaseManualLoop]);

  // External track changes (library/queue click, next/previous, playlist
  // play) land here. Transitions we drive ourselves already have the new
  // deck's loadedTrackId pre-set to match, so this effect is a no-op for
  // those and only does real work for genuinely new external picks —
  // which always start at the literal beginning, preserving "play this
  // track from the top" semantics for a direct click (only mix
  // transitions use the analyzed entry point).
  useEffect(() => {
    if (!currentTrack) {
      dropInsert();
      return;
    }
    if (crossSourceFadeTimeoutRef.current != null) {
      clearTimeout(crossSourceFadeTimeoutRef.current);
      crossSourceFadeTimeoutRef.current = null;
    }
    if (currentTrack.source !== "local") {
      // Ownership transferred to YouTubeDeckStage — release
      // both local decks so nothing local keeps playing underneath.
      cancelTransition();
      cancelMashup();
      cancelLoop();
      cancelBackspin();
      cancelTempoRamp();
      cancelSongSync();
      cancelReversePlayback();
      releaseManualLoop();
      dropInsert();
      (["A", "B"] as DeckId[]).forEach((id) => deckEl(id)?.pause());
      loadedTrackId.current = { A: null, B: null };
      return;
    }
    if (loadedTrackId.current[activeDeck] === currentTrack.id) return;

    dropInsert();
    cancelTransition();
    cancelMashup();
    cancelLoop();
    cancelBackspin();
    cancelTempoRamp();
    cancelSongSync();
    cancelReversePlayback();
    releaseManualLoop();

    const idleId: DeckId = activeDeck === "A" ? "B" : "A";
    const idleEl = deckEl(idleId);
    if (idleEl) {
      idleEl.pause();
      idleEl.removeAttribute("src");
      idleEl.load();
    }
    preloadedRef.current = null;
    incomingHoldSinceRef.current = null;
    resetDeckNodes(idleId, 0);
    loadedTrackId.current[idleId] = null;

    loadedTrackId.current[activeDeck] = currentTrack.id;
    const activeEl = deckEl(activeDeck);
    if (!activeEl) return;
    resetDeckNodes(activeDeck, 0);
    activeEl.playbackRate = 1;
    activeEl.src = playUrl(currentTrack);
    // A track that starts outside of a transition (a direct pick, or the
    // very first track of a session) fades in from silence instead of
    // snapping to full volume — tracks that arrive via a real transition
    // never hit this branch (loadedTrackId already matches), so this never
    // stacks with a transition's own gain curve.
    const activeNodes = deckNodesRef.current[activeDeck];
    const ctx = audioCtxRef.current;
    if (ctx && activeNodes) {
      const now = ctx.currentTime;
      activeNodes.gain.gain.cancelScheduledValues(now);
      activeNodes.gain.gain.setValueAtTime(0, now);
      activeNodes.gain.gain.linearRampToValueAtTime(1, now + TRACK_FADE_IN_SEC);
    }
    if (useStore.getState().isPlaying) {
      audioCtxRef.current?.resume().catch(() => {});
      activeEl.play().catch(() => {});
    }
  }, [
    currentTrack,
    activeDeck,
    cancelBackspin,
    cancelLoop,
    cancelMashup,
    cancelTempoRamp,
    cancelSongSync,
    cancelReversePlayback,
    releaseManualLoop,
    cancelTransition,
    deckEl,
    resetDeckNodes,
    dropInsert,
  ]);

  useEffect(() => {
    const activeEl = deckEl(activeDeck);
    if (!activeEl || !currentTrack || currentTrack.source !== "local") return;
    if (isPlaying) {
      audioCtxRef.current?.resume().catch(() => {});
      activeEl.play().catch(() => {});
    } else {
      activeEl.pause();
    }
  }, [isPlaying, activeDeck, currentTrack, deckEl]);

  useEffect(() => {
    masterGainRef.current?.gain.setValueAtTime(volume, audioCtxRef.current?.currentTime ?? 0);
  }, [volume]);

  // ---- Mixer: a read-only live view of the AI's own mixing. Every ~50ms,
  // mirror the *real* automation nodes mix-engine.ts (and mashups/tempo-ramps/
  // ducking elsewhere in this file) already drive into the store — nothing
  // here ever writes to a node. The user's only input stays Mix Now / the
  // Auto-DJ toggle; this panel just shows what those already do.
  useEffect(() => {
    const POLL_MS = 50;
    const meterBuffer = new Float32Array(256);
    // Degrees/tick at playbackRate 1, referenced to a real turntable's
    // 33 1/3 RPM (200 deg/sec) — jogAngle accumulates here, in this
    // effect's own closure, since it's purely a rendering concern with
    // no real audio-graph counterpart to read back from.
    const DEG_PER_TICK_AT_RATE_1 = 200 * (POLL_MS / 1000);
    const jogAngle: Record<DeckId, number> = { A: 0, B: 0 };
    const intervalId = setInterval(() => {
      const store = useStore.getState();
      (["A", "B"] as const).forEach((id) => {
        const nodes = deckNodesRef.current[id];
        if (!nodes) return;
        nodes.meterAnalyser.getFloatTimeDomainData(meterBuffer);
        let sumSquares = 0;
        for (let i = 0; i < meterBuffer.length; i++) sumSquares += meterBuffer[i] * meterBuffer[i];
        const rms = Math.sqrt(sumSquares / meterBuffer.length);
        store.setDeckMeterLevel(id, Math.min(1, rms * 2.5));

        store.setDeckEqLowDb(id, nodes.lowShelf.gain.value);
        store.setDeckFilterPos(id, filterStateToKnobPos(nodes.filter.type, nodes.filter.frequency.value));

        // the EQ board shows the playing deck's real bands: the listener's moves and the DJ's alike
        if (id === activeDeckRef.current) useEqBoard.getState().setLive({ low: nodes.lowShelf.gain.value, mid: nodes.eqMid.gain.value, high: nodes.eqHigh.gain.value });

        const el = deckEl(id);
        if (el && !el.paused) {
          jogAngle[id] = (jogAngle[id] + DEG_PER_TICK_AT_RATE_1 * el.playbackRate) % 360;
        }
        store.setDeckJogAngle(id, jogAngle[id]);
      });

      // Crossfader position: only meaningful while both decks are actually
      // audible (a transition/mashup/tempo-ramp handoff in progress) — derive
      // a share from their live gain values. Otherwise just snap to whichever
      // deck is solely active, regardless of what its gain node reads (a
      // ducking dip shouldn't make the fader look like it's mid-crossfade).
      const nodeA = deckNodesRef.current.A;
      const nodeB = deckNodesRef.current.B;
      const bothAudible = !audioARef.current?.paused && !audioBRef.current?.paused;
      if (nodeA && nodeB && bothAudible) {
        const a = nodeA.gain.gain.value;
        const b = nodeB.gain.gain.value;
        store.setCrossfaderPosition(a + b > 0 ? Math.min(1, Math.max(0, b / (a + b))) : 0.5);
      } else {
        store.setCrossfaderPosition(activeDeckRef.current === "A" ? 0 : 1);
      }

      // "vocal-layering"'s one-shot overlay voice, when active — same RMS
      // treatment as the per-deck meters above, off its own analyser tap.
      const overlay = transitionRef.current?.overlayNodes;
      if (transitionRef.current?.effect === "vocal-layer" && overlay?.analyser) {
        overlay.analyser.getFloatTimeDomainData(meterBuffer);
        let sumSquares = 0;
        for (let i = 0; i < meterBuffer.length; i++) sumSquares += meterBuffer[i] * meterBuffer[i];
        store.setVocalLayerVoiceLevel(Math.min(1, Math.sqrt(sumSquares / meterBuffer.length) * 2.5));
      } else {
        store.setVocalLayerVoiceLevel(0);
      }
    }, POLL_MS);
    return () => clearInterval(intervalId);
  }, [deckEl]);

  useEffect(() => {
    if (seekRequest == null || currentTrack?.source !== "local") return; // owned by YouTubeDeckStage
    // a sound insert was timed from the old position: it is planned afresh from the new one
    dropInsert();
    cancelTransition();
    cancelMashup();
    cancelLoop();
    cancelBackspin();
    cancelTempoRamp();
    cancelSongSync();
    cancelReversePlayback();
    releaseManualLoop();
    const activeEl = deckEl(activeDeck);
    if (activeEl) activeEl.currentTime = seekRequest;
    clearSeekRequest();
  }, [
    seekRequest,
    activeDeck,
    currentTrack,
    cancelBackspin,
    cancelLoop,
    cancelMashup,
    cancelTempoRamp,
    cancelSongSync,
    cancelReversePlayback,
    releaseManualLoop,
    clearSeekRequest,
    cancelTransition,
    deckEl,
    dropInsert,
  ]);

  return (
    <>
      {/* data-deck lets the sync test suite (lib/syncTestRunner.ts) watch exactly these two elements for stalls. */}
      {/* crossOrigin is required for createMediaElementSource to read samples
          from cross-origin audio (Vercel Blob) — without it the element still
          plays normally, but the Web Audio graph it feeds outputs silence. */}
      <audio ref={audioARef} data-deck="A" preload="auto" crossOrigin="anonymous" className="hidden" />
      <audio ref={audioBRef} data-deck="B" preload="auto" crossOrigin="anonymous" className="hidden" />
    </>
  );
}
