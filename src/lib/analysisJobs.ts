/**
 * Which track the background analyser should work on next (DualDeckStage.tsx runs the job and calls this when the
 * previous one finishes). Pure so the rules can be tested.
 *
 * The window is the playing track plus the next `ahead` LOCAL tracks of the queue. YouTube tracks have no audio file
 * to decode, so they don't take a slot: in a mixed queue the next local track is still found even with several
 * YouTube tracks between. The scan itself is capped so a queue of thousands of YouTube tracks isn't walked.
 */

import type { TrackAnalysis } from "@/lib/audio-analysis-core";
import { isPlaceholderAnalysis, measuredTempoOf } from "@/lib/fileTagAnalysis";
import { ANALYSIS_LOOKAHEAD } from "@/lib/lookahead";

/** One analysis job may take no longer than this before it is abandoned (and the track marked as unanalysable for now). */
export const ANALYSIS_JOB_TIMEOUT_MS = 90_000;
/** How many queue entries are looked at when searching for upcoming local tracks. */
const SCAN_LIMIT = 200;

export interface JobTrack {
  id: string;
  source: string;
}

export interface JobAnalysis {
  /** `undefined` = a song map was never attempted; `null` = tried, nothing usable; an object = has one. */
  songMap?: unknown;
}

export interface NextAnalysisJob<T> {
  track: T;
  /** "fresh": no analysis yet. "upgrade": persisted analysis from an earlier session that lacks a song map. */
  kind: "fresh" | "upgrade";
}

/** A tempo reading (BPM and how far to trust it) as the analysis stores it. */
/**
 * Whether every one of these songs has had its analysis stored (a real result, or the stored "nothing usable" fallback after a failure). Until then
 * the store has no entry and the engine's getAnalysis() hands back an empty fallback with no trusted tempo, so a plan made from it says "nothing to
 * do" for a pair that has simply not been read yet. Anything that judges a pair once and remembers the answer must wait for this first.
 */
export function analysesStored(trackAnalysis: Readonly<Record<string, unknown>>, trackIds: readonly string[]): boolean {
  return trackIds.every((id) => trackAnalysis[id] != null);
}

export interface TempoReading {
  bpm: number;
  bpmConfidence: number;
  fallback?: boolean;
}

/**
 * Whether an upgrade run's tempo should replace the persisted one: the BPM moved by more than 1% (the persisted
 * estimator read most 120 BPM tracks as 60), or the trust moved by more than 0.1 (a 120 that was only the
 * low-confidence fallback is now a measured 121). A fresh run that itself fell back to the neutral 120 never replaces a
 * persisted reading, since it knows less than what is already saved.
 */
export function tempoChanged(saved: TempoReading, fresh: TempoReading): boolean {
  if (fresh.fallback || !(fresh.bpm > 0)) return false;
  if (!(saved.bpm > 0)) return true;
  return Math.abs(fresh.bpm / saved.bpm - 1) > 0.01 || Math.abs(fresh.bpmConfidence - saved.bpmConfidence) > 0.1;
}

/**
 * Whether an upgrade run's analysis should replace the persisted one.
 *
 * The empty stand-in of a failed analysis is replaced by anything really measured, a weak tempo or no beat map included. A real one is replaced only by a
 * run with a beat map whose tempo disagrees, and never for a tempo set by hand: the saved tempo is then the admin's and not a measurement, so a fresh run
 * would "disagree" with it every session and be sent to the server again.
 */
export function upgradeReplacesSaved(saved: TrackAnalysis, fresh: TrackAnalysis, handSetBpm: number | undefined): boolean {
  if (isPlaceholderAnalysis(saved)) return !isPlaceholderAnalysis(fresh);
  // Measurement against measurement: `saved` may have a file tag laid over it.
  return !!fresh.songMap && handSetBpm == null && tempoChanged(measuredTempoOf(saved), fresh);
}

export function pickNextAnalysisJob<T extends JobTrack>({
  currentTrack,
  queue,
  trackAnalysis,
  inFlightId,
  ahead = ANALYSIS_LOOKAHEAD,
  scanLimit = SCAN_LIMIT,
  requested = [],
}: {
  currentTrack: T | null | undefined;
  queue: T[];
  trackAnalysis: Record<string, JobAnalysis | undefined>;
  /** The id of the job running right now, or null. One at a time: nothing else starts while this is set. */
  inFlightId: string | null;
  ahead?: number;
  scanLimit?: number;
  /** Tracks someone asked to have analysed ahead of time (a track just added to a playlist from Add Music). They get a turn only after the window above is done, and only a fresh analysis, never an upgrade. */
  requested?: T[];
}): NextAnalysisJob<T> | null {
  if (inFlightId != null) return null;

  const window: T[] = [];
  if (currentTrack && currentTrack.source === "local") window.push(currentTrack);
  const limit = Math.min(queue.length, Math.max(0, Math.floor(scanLimit)));
  let locals = 0;
  for (let i = 0; i < limit && locals < Math.max(0, Math.floor(ahead)); i++) {
    if (queue[i].source !== "local") continue;
    window.push(queue[i]);
    locals++;
  }

  for (const track of window) {
    const existing = trackAnalysis[track.id];
    if (!existing) return { track, kind: "fresh" };
    if (existing.songMap === undefined) return { track, kind: "upgrade" };
  }
  for (const track of requested) {
    if (track.source === "local" && !trackAnalysis[track.id]) return { track, kind: "fresh" };
  }
  return null;
}
