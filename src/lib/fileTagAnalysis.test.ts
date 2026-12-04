import { describe, expect, it } from "vitest";
import { tempoChanged } from "@/lib/analysisJobs";
import { fallbackAnalysis, type TrackAnalysis } from "@/lib/audio-analysis-core";
import { deckTempoLabel, findSong, isPlaceholderAnalysis, listedTempoKey, measuredTempoOf, pinnedTempo, selectionAnalysis, withFileTags } from "@/lib/fileTagAnalysis";
import { MIN_KEY_CONFIDENCE_FOR_SCORING, MIN_TEMPO_CONFIDENCE_FOR_TRUST, planTransition } from "@/lib/mix-engine";
import type { SongMap } from "@/lib/song-map";
import { planSongSync } from "@/lib/songSync";
import { FILE_TAG_CONFIDENCE, HAND_SET_CONFIDENCE } from "@/lib/songTempoKey";
import { buildSyncReport } from "@/lib/syncEngine";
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
const tagged = { fileTags: { bpm: 118, key: "G# minor", camelotKey: "1A" } };
const track = (id: string, over: Partial<Track> = {}) => ({ id, title: id, artist: "x", durationSec: 200, addedAt: 0, source: "local", sourceUrl: id, ...over }) as Track;

describe("withFileTags", () => {
  it("lays the tagged tempo and key over the measurement, trusted enough for every mixing decision", () => {
    const out = withFileTags(measured(), tagged);
    expect(out).toMatchObject({ bpm: 118, key: "G# minor", camelotKey: "1A", bpmConfidence: FILE_TAG_CONFIDENCE, keyConfidence: FILE_TAG_CONFIDENCE });
    expect(FILE_TAG_CONFIDENCE).toBeGreaterThan(MIN_TEMPO_CONFIDENCE_FOR_TRUST);
    expect(FILE_TAG_CONFIDENCE).toBeGreaterThan(MIN_KEY_CONFIDENCE_FOR_SCORING);
  });

  it("keeps everything else as measured, remembers the measured tempo, and leaves the measurement itself untouched", () => {
    const original = measured();
    const out = withFileTags(original, tagged);
    expect(out.beatGridOffsetSec).toBe(1.5);
    expect(out.waveformPeaks).toEqual([0.1, 1]);
    expect(measuredTempoOf(out)).toEqual({ bpm: 77, bpmConfidence: 0.39, fallback: false });
    expect(original).toEqual(measured());
  });

  it("keeps a trusted measurement that agrees with a rounded tag, and trusts it as far as the tag", () => {
    const out = withFileTags(measured({ bpm: 127.6, bpmConfidence: 0.6, songMap: mapAt(127.6) }), { fileTags: { bpm: 128 } });
    expect(out).toMatchObject({ bpm: 127.6, bpmConfidence: FILE_TAG_CONFIDENCE });
    expect(out.songMap).toEqual(mapAt(127.6));
  });

  it("takes the tag over a measurement that disagrees, is unsure, or is the stand-in", () => {
    expect(withFileTags(measured({ bpm: 125.9, bpmConfidence: 0.9 }), { fileTags: { bpm: 128 } }).bpm).toBe(128);
    expect(withFileTags(measured({ bpm: 127.6, bpmConfidence: 0.2 }), { fileTags: { bpm: 128 } }).bpm).toBe(128);
    expect(withFileTags(fallbackAnalysis(), { fileTags: { bpm: 121 } }).bpm).toBe(121);
  });

  it("puts a hand-set tempo and key over both the tag and the measurement, a cleared key included", () => {
    const out = withFileTags(measured({ bpm: 127.6, bpmConfidence: 0.9 }), { handSet: { bpm: 128, key: null, camelotKey: null } });
    expect(out).toMatchObject({ bpm: 128, bpmConfidence: HAND_SET_CONFIDENCE, key: null, camelotKey: null, keyConfidence: 0 });
  });

  it("uses the tag for one field beside a hand edit of the other", () => {
    expect(withFileTags(measured(), { fileTags: { bpm: 128 }, handSet: { key: "A minor", camelotKey: "8A" } })).toMatchObject({ bpm: 128, camelotKey: "8A", keyConfidence: HAND_SET_CONFIDENCE });
  });

  it("gives a song the analyser read nothing from a tempo, but no beat grid", () => {
    const out = withFileTags(fallbackAnalysis(), { fileTags: { bpm: 95 } });
    expect(out).toMatchObject({ bpm: 95, bpmConfidence: 0, fallback: true, keyConfidence: 0, camelotKey: null });
    expect(withFileTags(out, { fileTags: { bpm: 95 } })).toEqual(out);
    // Also when the stand-in comes back from the server, which calls every stored analysis real.
    expect(withFileTags({ ...fallbackAnalysis(), fallback: false }, { fileTags: { bpm: 95 } }).fallback).toBe(true);
  });

  it("counts a real but unsure measurement as a beat grid once the tempo is known", () => {
    expect(withFileTags(measured({ bpmConfidence: 0.1, fallback: true }), tagged).fallback).toBe(false);
  });

  it("applies a tempo and a key independently", () => {
    expect(withFileTags(measured(), { fileTags: { bpm: 118 } })).toMatchObject({ bpm: 118, camelotKey: "8B", keyConfidence: 0.05 });
    expect(withFileTags(measured(), { fileTags: { key: "G# minor", camelotKey: "1A" } })).toMatchObject({ bpm: 77, bpmConfidence: 0.39, camelotKey: "1A" });
  });

  it("drops a beat map tracked at another tempo, half time included, and keeps one at the tag's tempo", () => {
    expect(withFileTags(measured({ songMap: mapAt(77) }), tagged).songMap).toBeNull();
    expect(withFileTags(measured({ songMap: mapAt(59) }), tagged).songMap).toBeNull();
    expect(withFileTags(measured({ songMap: mapAt(120) }), tagged).songMap).toBeNull();
    expect(withFileTags(measured({ songMap: mapAt(117.9) }), tagged).songMap).toEqual(mapAt(117.9));
    expect(withFileTags(measured(), tagged).songMap).toBeUndefined();
  });

  it("returns the analysis itself with nothing to lay over it, and applies the same values only once", () => {
    const a = measured();
    expect(withFileTags(a, undefined)).toBe(a);
    expect(withFileTags(a, {})).toBe(a);
    expect(withFileTags(a, track("t"))).toBe(a);
    const once = withFileTags(a, tagged);
    expect(withFileTags(once, tagged)).toEqual(once);
  });

  it("lets the mix engine tempo-match a pair it could not judge from the measurements", () => {
    const unsure = measured({ bpm: 120, bpmConfidence: 0.1, fallback: true });
    const plan = (a: TrackAnalysis, b: TrackAnalysis) =>
      planTransition({ current: { track: track("a"), analysis: a }, next: { track: track("b"), analysis: b }, currentElapsedSec: 100 });
    expect(plan(unsure, unsure).tempoSync).toBe(false);
    expect(plan(withFileTags(unsure, { fileTags: { bpm: 124 } }), withFileTags(unsure, { fileTags: { bpm: 126 } })).tempoSync).toBe(true);
  });

  it("never lets a tag make a failed analysis something to line beats up with", () => {
    const good = withFileTags(measured(), { fileTags: { bpm: 124 } });
    const failed = withFileTags(fallbackAnalysis(), { fileTags: { bpm: 126 } });
    for (const [a, b] of [
      [good, failed],
      [failed, good],
    ]) {
      const pair = { current: { track: track("a"), analysis: a }, next: { track: track("b"), analysis: b }, currentElapsedSec: 100 };
      expect(planTransition(pair).tempoSync).toBe(false);
      expect(planSongSync(buildSyncReport(pair))).toEqual({ ok: false, reason: "tempo-unknown" });
    }
  });
});

describe("comparing a re-analysis with what is saved", () => {
  const overlaid = (bpm: number) => withFileTags(measured({ bpm, bpmConfidence: 0.95 }), tagged);

  it("sees no change when the audio reads as it did, whatever the tag says", () => {
    expect(tempoChanged(measuredTempoOf(overlaid(77)), measured({ bpm: 77, bpmConfidence: 0.95 }))).toBe(false);
  });

  it("sees a stale saved measurement even when the new one agrees with the tag", () => {
    expect(tempoChanged(measuredTempoOf(overlaid(60)), measured({ bpm: 118, bpmConfidence: 0.95 }))).toBe(true);
  });
});

describe("isPlaceholderAnalysis", () => {
  it("knows the stand-in of a failed analysis from a measurement, with or without a tag over it", () => {
    expect(isPlaceholderAnalysis(fallbackAnalysis())).toBe(true);
    expect(isPlaceholderAnalysis(withFileTags(fallbackAnalysis(), tagged))).toBe(true);
    expect(isPlaceholderAnalysis(measured())).toBe(false);
    expect(isPlaceholderAnalysis(measured({ bpmConfidence: 0, fallback: true }))).toBe(false);
  });
});

describe("selectionAnalysis", () => {
  it("is the song's analysis when it has one", () => {
    const a = measured();
    expect(selectionAnalysis(track("t", tagged), { t: a })).toBe(a);
  });

  it("stands in for a song nobody has played with its tags, claiming no beat grid", () => {
    expect(selectionAnalysis(track("t", tagged), {})).toMatchObject({ bpm: 118, camelotKey: "1A", fallback: true, waveformPeaks: [] });
    expect(selectionAnalysis(track("t", { fileTags: { camelotKey: "1A" } }), {})).toMatchObject({ bpm: 0, camelotKey: "1A" });
    expect(selectionAnalysis(track("t"), {})).toBeNull();
  });
});

describe("deckTempoLabel", () => {
  const song = track("t");
  const video = (over: Partial<Track> = {}) => ({ id: "v", title: "v", artist: "x", durationSec: 200, addedAt: 0, source: "youtube", youtubeVideoId: "v", ...over }) as Track;

  it("says a song is being analysed only while it has no analysis", () => {
    expect(deckTempoLabel(song, undefined)).toBe("Analyzing…");
    expect(deckTempoLabel(song, fallbackAnalysis())).toBe("No BPM");
    expect(deckTempoLabel(song, measured())).toBe("77 BPM");
  });

  it("shows a tagged or hand-set tempo over a failed analysis", () => {
    expect(deckTempoLabel(song, withFileTags(fallbackAnalysis(), { fileTags: { bpm: 126 } }))).toBe("126 BPM");
    expect(deckTempoLabel(song, withFileTags(fallbackAnalysis(), { handSet: { bpm: 100 } }))).toBe("100 BPM");
    // A key alone says nothing about the tempo.
    expect(deckTempoLabel(song, withFileTags(fallbackAnalysis(), { fileTags: { camelotKey: "1A" } }))).toBe("No BPM");
  });

  it("marks only a looked-up YouTube tempo as an estimate", () => {
    expect(deckTempoLabel(video(), undefined)).toBe("No BPM yet");
    expect(deckTempoLabel(video({ bpmSource: "metadata" } as Partial<Track>), measured())).toBe("77 BPM (est.)");
    expect(deckTempoLabel(video({ bpmSource: "tap" } as Partial<Track>), measured())).toBe("77 BPM");
    expect(deckTempoLabel(video({ bpmSource: "metadata", handSet: { bpm: 100 } } as Partial<Track>), measured())).toBe("77 BPM");
  });
});

describe("listedTempoKey", () => {
  it("lists a song with no analysis, or only a failed one, by its tags", () => {
    expect(listedTempoKey(track("t", tagged), undefined)).toEqual({ bpm: 118, key: "1A" });
    expect(listedTempoKey(track("t", tagged), withFileTags(fallbackAnalysis(), tagged))).toEqual({ bpm: 118, key: "1A" });
  });

  it("puts a hand edit over the tag, a cleared key included", () => {
    const song = track("t", { fileTags: { bpm: 118 }, handSet: { bpm: 100, key: null, camelotKey: null } });
    expect(listedTempoKey(song, undefined)).toEqual({ bpm: 100, key: null });
  });

  it("uses a real analysis as it stands, and says nothing about an unknown song", () => {
    expect(listedTempoKey(track("t", tagged), withFileTags(measured(), tagged))).toEqual({ bpm: 118, key: "1A" });
    expect(listedTempoKey(track("t"), measured())).toEqual({ bpm: 77, key: "8B" });
    expect(listedTempoKey(track("t"), fallbackAnalysis())).toEqual({ bpm: null, key: null });
  });
});

describe("pinnedTempo and findSong", () => {
  it("prefers the hand-set tempo, then the tag", () => {
    expect(pinnedTempo({ handSet: { bpm: 100 }, fileTags: { bpm: 90 } })).toBe(100);
    expect(pinnedTempo({ fileTags: { bpm: 90 } })).toBe(90);
    expect(pinnedTempo({})).toBeUndefined();
  });

  it("believes the first copy of a song it finds, even one without tags", () => {
    expect(findSong("b", [track("a")], [null], [track("b", { fileTags: { bpm: 99 } })])?.fileTags).toEqual({ bpm: 99 });
    expect(findSong("b", [track("b")], [track("b", { fileTags: { bpm: 88 } })])?.fileTags).toBeUndefined();
    expect(findSong("z", [track("a")])).toBeUndefined();
  });
});
