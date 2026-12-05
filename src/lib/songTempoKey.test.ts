import { describe, expect, it } from "vitest";
import { chooseTempo, feelTempo, handSetFields, holdsNoMeasurement, manualSourceFor, mixedTempoKey, tempoKeySourcesOf, titleNamesTwoTempos, type TempoKeyColumns } from "@/lib/songTempoKey";

const song = (over: Partial<TempoKeyColumns> = {}): TempoKeyColumns => ({
  title: "Song (Clean)",
  bpm: 85,
  key: "C major",
  camelotKey: "8B",
  bpmSource: null,
  tagBpm: 128,
  tagKey: "A minor",
  tagCamelotKey: "8A",
  ...over,
});

describe("titleNamesTwoTempos", () => {
  it("recognises the ways DJ pool titles name a tempo change", () => {
    for (const title of [
      "Santa Tell Me (Rob Rivera Transition 125-96) (Clean Short Edit)",
      "Just Might Go (DJ Nasa 130-140 Transition)",
      "Cero Condiciones (LeXeDIT Acapella Break 114-122)",
      "Stronger vs Work It (Anthem Kingz 104-102 Wordplay Edit)",
      "It's Goin Down Like Me (Scooter Segway 84-88 BPM)",
      "Ayy Ladies vs Titi Me Pregunto (DJ Nasa Segue 103-111)",
      "Song (Transition 100 to 128)",
    ])
      expect(titleNamesTwoTempos(title), title).toBe(true);
  });

  it("leaves ordinary titles alone", () => {
    for (const title of ["12 to 12 (Clean)", "Súbelo ID002-24", "Hits 90-100 Club Mix", "Break Up 1999-2000", "Transition (Intro 128)", "Switch 126-126", "Break 24-7"])
      expect(titleNamesTwoTempos(title), title).toBe(false);
  });
});

describe("holdsNoMeasurement", () => {
  const row = { source: "local", waveformPeaksJson: "[]" as string | null, beatGridOffsetSec: 0 as number | null };

  it("is true for a local song with nothing stored, or only the stand-in of a failed analysis", () => {
    expect(holdsNoMeasurement(row)).toBe(true);
    expect(holdsNoMeasurement({ ...row, waveformPeaksJson: null, beatGridOffsetSec: null })).toBe(true);
  });

  it("is false once anything was measured, and for a video", () => {
    expect(holdsNoMeasurement({ ...row, waveformPeaksJson: "[0.5]" })).toBe(false);
    expect(holdsNoMeasurement({ ...row, beatGridOffsetSec: 0.4 })).toBe(false);
    expect(holdsNoMeasurement({ ...row, source: "youtube" })).toBe(false);
  });
});

describe("hand-set markers", () => {
  it("says which fields each marker covers", () => {
    expect(handSetFields("manual")).toEqual({ tempo: true, key: true });
    expect(handSetFields("manual-tempo")).toEqual({ tempo: true, key: false });
    expect(handSetFields("manual-key")).toEqual({ tempo: false, key: true });
    for (const source of [null, undefined, "tap", "metadata"]) expect(handSetFields(source)).toEqual({ tempo: false, key: false });
  });

  it("adds a new hand edit to what was already set by hand", () => {
    expect(manualSourceFor(null, { tempo: true, key: false })).toBe("manual-tempo");
    expect(manualSourceFor("tap", { tempo: false, key: true })).toBe("manual-key");
    expect(manualSourceFor("manual-key", { tempo: true, key: false })).toBe("manual");
    expect(manualSourceFor("manual", { tempo: false, key: true })).toBe("manual");
  });
});

describe("tempoKeySourcesOf", () => {
  it("is the file's tags for a song nobody edited", () => {
    expect(tempoKeySourcesOf(song())).toEqual({ fileTags: { bpm: 128, key: "A minor", camelotKey: "8A" } });
    expect(tempoKeySourcesOf(song({ tagBpm: null, tagKey: null, tagCamelotKey: null }))).toEqual({});
  });

  it("replaces only the field set by hand, and keeps the other field's tag", () => {
    expect(tempoKeySourcesOf(song({ bpmSource: "manual-key" }))).toEqual({ fileTags: { bpm: 128 }, handSet: { key: "C major", camelotKey: "8B" } });
    expect(tempoKeySourcesOf(song({ bpmSource: "manual-tempo" }))).toEqual({ fileTags: { key: "A minor", camelotKey: "8A" }, handSet: { bpm: 85 } });
    expect(tempoKeySourcesOf(song({ bpmSource: "manual", key: null, camelotKey: null }))).toEqual({ handSet: { bpm: 85, key: null, camelotKey: null } });
  });

  it("drops the tempo tag of a tempo-change edit, but not its key, nor a tempo set by hand", () => {
    const title = "Big Santa (DJ Nasa 120-104 Transition)";
    expect(tempoKeySourcesOf(song({ title }))).toEqual({ fileTags: { key: "A minor", camelotKey: "8A" } });
    expect(tempoKeySourcesOf(song({ title, bpmSource: "manual-tempo" })).handSet).toEqual({ bpm: 85 });
  });
});

describe("mixedTempoKey", () => {
  const stored = (over: Partial<Parameters<typeof mixedTempoKey>[0]> = {}) => ({ ...song(), bpmConfidence: 0.8, keyConfidence: 0.6, ...over });
  const untagged = { tagBpm: null, tagKey: null, tagCamelotKey: null };

  it("is the tag over the measurement, and a hand edit over both", () => {
    expect(mixedTempoKey(stored())).toEqual({ bpm: 128, camelot: "8A" });
    expect(mixedTempoKey(stored(untagged))).toEqual({ bpm: 85, camelot: "8B" });
    expect(mixedTempoKey(stored({ bpmSource: "manual" }))).toEqual({ bpm: 85, camelot: "8B" });
    expect(mixedTempoKey(stored({ bpm: 127.6 }))).toEqual({ bpm: 127.6, camelot: "8A" });
  });

  it("knows a tagged song nobody has played", () => {
    expect(mixedTempoKey(stored({ bpm: null, bpmConfidence: null, key: null, camelotKey: null, keyConfidence: null }))).toEqual({ bpm: 128, camelot: "8A" });
  });

  it("gives no key where the measured one is unsure and nothing lies over it, or the admin cleared it", () => {
    expect(mixedTempoKey(stored({ ...untagged, keyConfidence: 0.05 })).camelot).toBeNull();
    expect(mixedTempoKey(stored({ bpmSource: "manual-key", key: null, camelotKey: null })).camelot).toBeNull();
  });

  it("leaves the tempo tag of a tempo-change edit alone", () => {
    expect(mixedTempoKey(stored({ title: "Song (Transition 120-104)" })).bpm).toBe(85);
  });
});

describe("a tag that may be counted at half speed", () => {
  const read = (bpm: number, bpmConfidence = 0.7) => ({ bpm, bpmConfidence, fallback: false });

  it("keeps a trusted measurement at double a slow tag, so bars are not counted twice as long", () => {
    expect(chooseTempo(read(128.2), { fileTags: { bpm: 64 } })).toMatchObject({ bpm: 128.2, from: "measured" });
    expect(mixedTempoKey({ ...song({ bpm: 128.2, tagBpm: 64 }), bpmConfidence: 0.7, keyConfidence: 0.6 }).bpm).toBe(128.2);
  });

  it("takes the tag over a double that is unsure, over a double of a tag that is not slow, and over half the tag", () => {
    expect(chooseTempo(read(128, 0.2), { fileTags: { bpm: 64 } })?.bpm).toBe(64);
    expect(chooseTempo(read(180), { fileTags: { bpm: 90 } })?.bpm).toBe(90);
    expect(chooseTempo(read(64), { fileTags: { bpm: 128 } })?.bpm).toBe(128);
    expect(chooseTempo(read(128), { handSet: { bpm: 64 } })?.bpm).toBe(64);
  });

  it("says nothing about how lively the song is when only the tag says it", () => {
    expect(feelTempo(64, { fileTags: { bpm: 64 } })).toBeNull();
    expect(feelTempo(128.2, { fileTags: { bpm: 64 } })).toBe(128.2);
    expect(feelTempo(70.3, { fileTags: { bpm: 70 } })).toBe(70.3);
    expect(feelTempo(90, { fileTags: { bpm: 90 } })).toBe(90);
    expect(feelTempo(64, { handSet: { bpm: 64 } })).toBe(64);
    expect(feelTempo(64, {})).toBe(64);
    expect(feelTempo(null, { fileTags: { bpm: 64 } })).toBeNull();
  });

  it("lets a reading of the audio say which speed a slow tag counts at, even one too unsure to mix by", () => {
    const tag = { fileTags: { bpm: 64 } };
    expect(feelTempo(64, tag, read(128, 0.2))).toBe(128);
    expect(feelTempo(64, tag, read(64.3, 0.2))).toBe(64.3);
    expect(feelTempo(64, tag, read(64, 0.9))).toBe(64);
    // Not a reading at all, or one that says something else.
    expect(feelTempo(64, tag, read(128, 0.1))).toBeNull();
    expect(feelTempo(64, tag, { ...read(128, 0.2), fallback: true })).toBeNull();
    expect(feelTempo(64, tag, read(94, 0.9))).toBeNull();
    expect(feelTempo(64, tag, null)).toBeNull();
  });
});
