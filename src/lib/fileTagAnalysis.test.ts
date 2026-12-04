import { describe, expect, it } from "vitest";
import { fallbackAnalysis, type TrackAnalysis } from "@/lib/audio-analysis-core";
import { FILE_TAG_CONFIDENCE, fileTagsById, withFileTags } from "@/lib/fileTagAnalysis";
import { MIN_KEY_CONFIDENCE_FOR_SCORING, MIN_TEMPO_CONFIDENCE_FOR_TRUST, planTransition } from "@/lib/mix-engine";
import type { SongMap } from "@/lib/song-map";
import type { Track } from "@/types/music";

const measured = (over: Partial<TrackAnalysis> = {}): TrackAnalysis => ({
  ...fallbackAnalysis(),
  bpm: 77,
  bpmConfidence: 0.39,
  beatGridOffsetSec: 1.5,
  key: "C major",
  keyConfidence: 0.05,
  camelotKey: "8B",
  waveformPeaks: [0.1, 1],
  fallback: false,
  ...over,
});
const mapAt = (bpm: number) => ({ bpm }) as SongMap;
const tags = { bpm: 118, key: "G# minor", camelotKey: "1A" };

describe("withFileTags", () => {
  it("lays the tagged tempo and key over the measurement, trusted enough for every mixing decision", () => {
    const out = withFileTags(measured(), tags);
    expect(out).toMatchObject({ bpm: 118, key: "G# minor", camelotKey: "1A", bpmConfidence: FILE_TAG_CONFIDENCE, keyConfidence: FILE_TAG_CONFIDENCE });
    expect(FILE_TAG_CONFIDENCE).toBeGreaterThan(MIN_TEMPO_CONFIDENCE_FOR_TRUST);
    expect(FILE_TAG_CONFIDENCE).toBeGreaterThan(MIN_KEY_CONFIDENCE_FOR_SCORING);
  });

  it("keeps everything else as measured, and leaves the measurement itself untouched", () => {
    const original = measured();
    const out = withFileTags(original, tags);
    expect(out.beatGridOffsetSec).toBe(1.5);
    expect(out.waveformPeaks).toEqual([0.1, 1]);
    expect(original).toEqual(measured());
  });

  it("gives a song the analyser could not read a tempo from the tag", () => {
    expect(withFileTags(fallbackAnalysis(), { bpm: 95 })).toMatchObject({ bpm: 95, fallback: false, bpmConfidence: FILE_TAG_CONFIDENCE, keyConfidence: 0, camelotKey: null });
  });

  it("applies a tempo and a key independently", () => {
    expect(withFileTags(measured(), { bpm: 118 })).toMatchObject({ bpm: 118, camelotKey: "8B", keyConfidence: 0.05 });
    expect(withFileTags(measured(), { key: "G# minor", camelotKey: "1A" })).toMatchObject({ bpm: 77, bpmConfidence: 0.39, camelotKey: "1A" });
  });

  it("drops a beat map tracked at another tempo, half time included, and keeps one at the tag's tempo", () => {
    expect(withFileTags(measured({ songMap: mapAt(77) }), tags).songMap).toBeNull();
    expect(withFileTags(measured({ songMap: mapAt(59) }), tags).songMap).toBeNull();
    expect(withFileTags(measured({ songMap: mapAt(117.9) }), tags).songMap).toEqual(mapAt(117.9));
    expect(withFileTags(measured(), tags).songMap).toBeUndefined();
  });

  it("returns the analysis itself with no tags, and applies the same tags only once", () => {
    const a = measured();
    expect(withFileTags(a, undefined)).toBe(a);
    expect(withFileTags(a, {})).toBe(a);
    const once = withFileTags(a, tags);
    expect(withFileTags(once, tags)).toEqual(once);
  });

  it("lets the mix engine tempo-match a pair it could not judge from the measurements", () => {
    const track = (id: string): Track => ({ id, title: id, artist: "x", durationSec: 200, addedAt: 0, source: "local", sourceUrl: id });
    const unsure = measured({ bpm: 120, bpmConfidence: 0.1, fallback: true });
    const plan = (a: TrackAnalysis, b: TrackAnalysis) =>
      planTransition({ current: { track: track("a"), analysis: a }, next: { track: track("b"), analysis: b }, currentElapsedSec: 100 });
    expect(plan(unsure, unsure).tempoSync).toBe(false);
    expect(plan(withFileTags(unsure, { bpm: 124 }), withFileTags(unsure, { bpm: 126 })).tempoSync).toBe(true);
  });
});

describe("fileTagsById", () => {
  const track = (id: string, fileTags?: Track["fileTags"]): Track => ({ id, title: id, artist: "x", durationSec: 1, addedAt: 0, source: "local", sourceUrl: id, fileTags });

  it("finds the tags in whichever list holds the song", () => {
    expect(fileTagsById("b", [track("a", { bpm: 1 })], [null], [track("b", { bpm: 99 })])).toEqual({ bpm: 99 });
    expect(fileTagsById("b", [track("b")], [track("b", { bpm: 88 })])).toEqual({ bpm: 88 });
    expect(fileTagsById("z", [track("a", { bpm: 1 })])).toBeUndefined();
  });
});
