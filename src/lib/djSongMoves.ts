// More DJ moves over a song (under the "DJ EQ moves" switch): the build into a drop gets a high-pass filter sweep, or a one-bar mid dip, that lets go on the
// drop's bar line. Each is aimed at a build/drop pair the song's own analysis found, so it only happens where the song really has a drop, never at random: the
// first drop of a song gets the sweep, the next the dip, and so on, so a song with several drops does not repeat one trick. At most one such move per eight
// bars, and only at a tempo where the ramps sound right. Pure: planSongMove decides, applySongMove writes the automation. The filter's type cannot be put on the
// audio clock, so a move is only handed over when its start is a moment away (SONG_MOVE_LEAD_SEC), and the filter is put at its neutral setting first.
import type { TrackAnalysis } from "@/lib/audio-analysis";
import { barsToSec, barsUntil, beatLengthSec, gapElapsed, nextBoundary } from "@/lib/djMoves";

export const SONG_MOVE_MIN_GAP_BARS = 8;
/** Tempos the moves are allowed at. */
export const SONG_MOVE_BPM_RANGE = { min: 80, max: 180 } as const;
/** A move is handed to the audio clock when it starts within this many seconds (the filter's type changes at once, so it must not be set long before). */
export const SONG_MOVE_LEAD_SEC = 0.6;
/**
 * A move whose start has gone by this far is still started (its ramp just has a little less time). A browser tab in the background runs its timers about once a
 * second, so the window from LEAD to LATE has to be wider than that or a tick could fall on neither side of it.
 */
export const SONG_MOVE_LATE_SEC = 1.0;
/** The sweep goes from just under what is audible up to this, over up to this many bars, and lets go on the drop. */
export const SWEEP_FROM_HZ = 20;
export const SWEEP_TO_HZ = 1400;
export const SWEEP_BARS = 2;
/** The mid dip: how far the mids go down in the bar before a drop, over a beat, and how fast they come back on the drop (in beats). */
export const MID_DIP_DB = -18;
export const MID_DIP_RELEASE_BEATS = 0.5;

export type SongMoveKind = "filter-sweep-into-drop" | "mid-dip-into-drop";

export interface SongMove {
  kind: SongMoveKind;
  /** Where in the song the move starts, and the drop's bar line it lets go on, in seconds. */
  startSec: number;
  dropSec: number;
  /** Which of the song's build/drop pairs it is for (0 is the first). */
  pairIndex: number;
  /** For a sweep: the cutoff goes from `fromHz` to `toHz` over the move. */
  fromHz?: number;
  toHz?: number;
  /** For a dip: the mid gain goes to `midDb` over `rampSec`, and back to flat on the drop over `releaseSec`. */
  midDb?: number;
  rampSec?: number;
  releaseSec?: number;
  /** Shown in the AI DJ board, e.g. "128 BPM, drop in 2 bars". */
  reason: string;
}

export interface SongMoveContext {
  analysis: TrackAnalysis;
  durationSec: number;
  currentTimeSec: number;
  /** Where in the song the last one of these moves started, or null when none has. */
  lastMoveAtSec: number | null;
  bpmRange?: { min: number; max: number };
}

export const SONG_MOVE_LABELS: Record<SongMoveKind, string> = {
  "filter-sweep-into-drop": "filter sweep into the drop",
  "mid-dip-into-drop": "mid dip into the drop",
};

/** The next move for the playing song, or null when none is due right now (no drop close enough, wrong tempo, too soon after the last, or no grid). */
export function planSongMove(ctx: SongMoveContext): SongMove | null {
  const { analysis, currentTimeSec: now } = ctx;
  const bpm = analysis.bpm;
  const range = ctx.bpmRange ?? SONG_MOVE_BPM_RANGE;
  if (analysis.fallback || !(bpm >= range.min && bpm <= range.max)) return null;
  if (!gapElapsed(ctx.lastMoveAtSec, now, barsToSec(SONG_MOVE_MIN_GAP_BARS, bpm))) return null;

  const bar = barsToSec(1, bpm);
  const beat = beatLengthSec(bpm);
  for (const [pairIndex, pair] of analysis.buildDropPairs.entries()) {
    const dropSec = nextBoundary(analysis, pair.dropAtSec - 1e-3, "bar");
    if (dropSec == null || dropSec <= now) continue;
    // only inside the build itself (from a bar before it starts), and at least a bar of it must be left to do the move in
    if (now < pair.buildAtSec - bar) continue;
    const sweep = pairIndex % 2 === 0;
    // the full-length move first; a sweep that missed its start (a build with less than two bars left) falls back to one bar
    const lengths = sweep ? [SWEEP_BARS, 1] : [1];
    // handed over only when it is about to begin, or has only just begun
    const bars = lengths.find((n) => {
      const lead = dropSec - n * bar - now;
      return lead <= SONG_MOVE_LEAD_SEC && lead >= -SONG_MOVE_LATE_SEC && dropSec - now > 0.1;
    });
    if (bars === undefined) continue;
    const startSec = dropSec - bars * bar;
    const reason = `${Math.round(bpm)} BPM, drop in ${barsUntil(dropSec, now, bpm)} bars`;
    return sweep
      ? { kind: "filter-sweep-into-drop", startSec, dropSec, pairIndex, fromHz: SWEEP_FROM_HZ, toHz: SWEEP_TO_HZ, reason }
      : { kind: "mid-dip-into-drop", startSec, dropSec, pairIndex, midDb: MID_DIP_DB, rampSec: beat, releaseSec: beat * MID_DIP_RELEASE_BEATS, reason };
  }
  return null;
}

/** The parameters a move writes, as the deck's own nodes: anything with AudioParam's scheduling calls fits. */
export interface SongMoveParam {
  value: number;
  cancelScheduledValues(startTime: number): unknown;
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
  exponentialRampToValueAtTime(value: number, endTime: number): unknown;
}
export interface SongMoveTarget {
  filterFrequency: SongMoveParam;
  /** Puts the deck's filter on a type (it cannot be scheduled, so the caller sets it when the move is handed over, and back to neutral after). */
  setFilterType: (type: "highpass" | "allpass") => void;
  midGain: SongMoveParam;
}

/**
 * Writes a move's automation on the audio clock. `startCtxTime` and `dropCtxTime` are the audio-clock times of its start and of the drop it lets go on (the
 * caller converts from song positions, with the playback rate); it never begins before `nowCtxTime`. Returns when the move is over on the audio clock, so the
 * caller can put the filter back to neutral after it.
 */
export function applySongMove(target: SongMoveTarget, move: SongMove, startCtxTime: number, dropCtxTime: number, nowCtxTime: number): number {
  const start = Math.max(startCtxTime, nowCtxTime);
  const dropCtx = Math.max(dropCtxTime, start);
  if (move.kind === "filter-sweep-into-drop") {
    const from = move.fromHz ?? SWEEP_FROM_HZ;
    const to = move.toHz ?? SWEEP_TO_HZ;
    const f = target.filterFrequency;
    f.cancelScheduledValues(nowCtxTime);
    f.setValueAtTime(from, nowCtxTime); // flat until the sweep begins: the type changes now, and a high-pass at 20 Hz is not heard
    target.setFilterType("highpass");
    f.setValueAtTime(from, start);
    f.exponentialRampToValueAtTime(to, dropCtx);
    f.setValueAtTime(from, dropCtx + 0.01); // lets go on the drop
    return dropCtx + 0.05;
  }
  const m = target.midGain;
  const dip = move.midDb ?? MID_DIP_DB;
  const ramp = move.rampSec ?? 0.5;
  m.cancelScheduledValues(nowCtxTime);
  m.setValueAtTime(m.value, start);
  m.linearRampToValueAtTime(dip, start + ramp);
  m.setValueAtTime(dip, dropCtx);
  m.linearRampToValueAtTime(0, dropCtx + (move.releaseSec ?? 0.25));
  return dropCtx + (move.releaseSec ?? 0.25);
}
