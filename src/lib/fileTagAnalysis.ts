/**
 * A song's file tags (and anything the admin set by hand), laid over the app's measurement of it for playback. The database keeps tags and measurements
 * apart (Track.tagBpm / tagKey / tagCamelotKey beside bpm / key / camelotKey) and the player never saves a tag as a measurement: the overlay happens in
 * the browser, where the mixing reads store.trackAnalysis. Which value wins is decided in lib/songTempoKey.ts. Everything else in an analysis (beat
 * anchor, waveform, drops) stays as measured.
 */
import { fallbackAnalysis, type TrackAnalysis } from "@/lib/audio-analysis-core";
import { chooseKey, chooseTempo, type TempoKeySources, type TempoReadingLike } from "@/lib/songTempoKey";
import { sameTempo } from "@/lib/tempoRatio";
import type { Track } from "@/types/music";

/** The tempo as the app measured it, under whatever has been laid over it. */
export function measuredTempoOf(analysis: TrackAnalysis): TempoReadingLike {
  return analysis.measured ?? { bpm: analysis.bpm, bpmConfidence: analysis.bpmConfidence, fallback: analysis.fallback };
}

/** True for the stand-in an analysis that failed leaves behind (fallbackAnalysis): nothing in it was measured, its beat anchor included. */
export function isPlaceholderAnalysis(analysis: TrackAnalysis): boolean {
  return measuredTempoOf(analysis).bpmConfidence === 0 && analysis.waveformPeaks.length === 0 && analysis.beatGridOffsetSec === 0;
}

/** The analysis the mixing should use for a song. Returns the analysis itself when there is nothing to lay over it. Safe to apply twice. */
export function withFileTags(analysis: TrackAnalysis, sources: TempoKeySources | undefined): TrackAnalysis {
  if (!sources) return analysis;
  const measured = measuredTempoOf(analysis);
  const tempo = chooseTempo(measured, sources);
  const key = chooseKey(sources);
  if (!tempo && !key) return analysis;
  const out: TrackAnalysis = { ...analysis };
  if (tempo) {
    out.measured = measured;
    out.bpm = tempo.bpm;
    // A known tempo does not make up a beat grid: after a failed analysis nothing may line beats up by it. The beat features refuse a `fallback`
    // analysis; the tempo sync and Song Sync judge by confidence, so that stays at nothing too.
    out.fallback = isPlaceholderAnalysis(analysis);
    out.bpmConfidence = out.fallback ? 0 : tempo.confidence;
    // A beat map tracked at some other tempo would contradict it: better none than a wrong one.
    if (out.songMap && !sameTempo(out.songMap.bpm, tempo.bpm)) out.songMap = null;
  }
  if (key) {
    out.key = key.key;
    out.camelotKey = key.camelotKey;
    out.keyConfidence = key.confidence;
  }
  return out;
}

/** The tempo a song's beats should be tracked at, when it is known without measuring. */
export function pinnedTempo(song: TempoKeySources): number | undefined {
  return song.handSet?.bpm ?? song.fileTags?.bpm;
}

/**
 * What the song pickers (shuffle, radio, the AI DJ) know about a song: its analysis, or for a song that has none yet, its tags alone. The stand-in is
 * marked `fallback` (no beat grid, no waveform) and is never stored, so the song is still analysed when its turn comes.
 */
export function selectionAnalysis(track: Track, analyses: Record<string, TrackAnalysis>): TrackAnalysis | null {
  const analysed = analyses[track.id];
  if (analysed) return analysed;
  const tempo = chooseTempo(null, track);
  const key = chooseKey(track);
  if (!tempo && !key?.camelotKey) return null;
  return {
    ...fallbackAnalysis(),
    // 0, not the neutral 120: an unknown tempo must not read as a match with another song at 120.
    bpm: tempo?.bpm ?? 0,
    bpmConfidence: tempo?.confidence ?? 0,
    key: key?.key ?? null,
    camelotKey: key?.camelotKey ?? null,
    keyConfidence: key?.confidence ?? 0,
  };
}

/** The tempo and key a song is listed and searched by (Add Music): its analysis when there is a real one, else what its tags or a hand edit say. */
export function listedTempoKey(track: Track, analysis: TrackAnalysis | undefined): { bpm: number | null; key: string | null } {
  const real = analysis && !analysis.fallback ? analysis : null;
  const bpm = real ? real.bpm : (chooseTempo(null, track)?.bpm ?? (track.source === "local" ? (track.bpm ?? null) : null));
  return { bpm: bpm != null && bpm > 0 ? bpm : null, key: real ? real.camelotKey : (chooseKey(track)?.camelotKey ?? null) };
}

/** A deck's tempo badge. Only a local song with nothing stored yet is still being analysed: a stored analysis, a failed one included, will not change by waiting. */
export function deckTempoLabel(track: Track, analysis: TrackAnalysis | undefined): string {
  // A tempo from a tag or a hand edit (`measured` is then set) is known even when the analysis under it failed.
  if (analysis && analysis.bpm > 0 && (!analysis.fallback || analysis.measured)) {
    const estimated = track.source === "youtube" && track.bpmSource === "metadata" && track.handSet?.bpm == null;
    return `${Math.round(analysis.bpm)} BPM${estimated ? " (est.)" : ""}`;
  }
  if (track.source === "youtube") return "No BPM yet";
  return analysis ? "No BPM" : "Analyzing…";
}

/** A song, looked up by id in these lists in order: the first copy found is the one believed. */
export function findSong(trackId: string, ...lists: readonly (readonly (Track | null | undefined)[])[]): Track | undefined {
  for (const list of lists) {
    const found = list.find((t) => t?.id === trackId);
    if (found) return found;
  }
  return undefined;
}
