/**
 * The BPM and key from a song's own file tags, laid over the app's measurement of it for playback. The database keeps the two apart (Track.tagBpm /
 * tagKey / tagCamelotKey beside bpm / key / camelotKey) and only measurements are ever written to the latter; the overlay happens in the browser,
 * where the mixing reads store.trackAnalysis. Everything else in an analysis (beat anchor, waveform, drops) stays as measured.
 */
import type { TrackAnalysis } from "@/lib/audio-analysis-core";
import { sameTempo } from "@/lib/tempoRatio";
import type { FileTags, Track } from "@/types/music";

/** How far a tagged tempo or key is trusted: above every bar the mixing sets, short of certainty. */
export const FILE_TAG_CONFIDENCE = 0.9;

/** The analysis the mixing should use for a song with these tags. Returns the analysis itself when there is nothing to lay over it. Safe to apply twice. */
export function withFileTags(analysis: TrackAnalysis, tags: FileTags | undefined): TrackAnalysis {
  if (!tags || (tags.bpm == null && !tags.camelotKey)) return analysis;
  const out: TrackAnalysis = { ...analysis };
  if (tags.bpm != null) {
    out.bpm = tags.bpm;
    out.bpmConfidence = FILE_TAG_CONFIDENCE;
    out.fallback = false;
    // A beat map tracked at some other tempo would contradict the tag: better none than a wrong one.
    if (out.songMap && !sameTempo(out.songMap.bpm, tags.bpm)) out.songMap = null;
  }
  if (tags.camelotKey) {
    out.camelotKey = tags.camelotKey;
    out.key = tags.key ?? null;
    out.keyConfidence = FILE_TAG_CONFIDENCE;
  }
  return out;
}

/** The file tags of a song, looked up by id in whichever of these lists holds it. */
export function fileTagsById(trackId: string, ...lists: readonly (readonly (Track | null | undefined)[])[]): FileTags | undefined {
  for (const list of lists) {
    const found = list.find((t) => t?.id === trackId);
    if (found?.fileTags) return found.fileTags;
  }
  return undefined;
}
