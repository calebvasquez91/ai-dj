import { describe, expect, it } from "vitest";
import type { Track as PrismaTrack } from "@/generated/prisma/client";
import { toTrackApiResponse, toTrackSummary } from "./trackApi";

function makePrismaTrack(overrides: Partial<PrismaTrack> = {}): PrismaTrack {
  return {
    id: "t1",
    userId: "u1",
    title: "Song",
    artist: "Artist",
    durationSec: 200,
    source: "local",
    storageKey: "file-1",
    mimeType: "audio/mpeg",
    thumbnailUrl: null,
    playPreference: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    bpm: null,
    bpmConfidence: null,
    beatGridOffsetSec: null,
    energyOnsetSec: null,
    key: null,
    keyConfidence: null,
    camelotKey: null,
    breakdownAtSec: null,
    dropAtSec: null,
    buildDropPairsJson: null,
    waveformPeaksJson: null,
    lyricalFingerprintJson: null,
    hotCueOverridesJson: null,
    ...overrides,
  } as PrismaTrack;
}

describe("toTrackApiResponse", () => {
  it("returns a LocalTrack shape with a sourceUrl for source='local'", () => {
    const response = toTrackApiResponse(makePrismaTrack());
    expect(response.source).toBe("local");
    expect(response).toHaveProperty("sourceUrl");
    expect(response).not.toHaveProperty("youtubeVideoId");
  });

  it("returns a YouTubeTrack shape with youtubeVideoId (from storageKey) and no sourceUrl/analysis for source='youtube'", () => {
    const response = toTrackApiResponse(
      makePrismaTrack({ source: "youtube", storageKey: "dQw4w9WgXcQ", bpm: null })
    );
    expect(response.source).toBe("youtube");
    expect(response).not.toHaveProperty("sourceUrl");
    if (response.source === "youtube") {
      expect(response.youtubeVideoId).toBe("dQw4w9WgXcQ");
    }
    expect(response.analysis).toBeNull();
  });
});

describe("per-person data on a shared song", () => {
  const song = {
    id: "t1",
    userId: "someone-else",
    title: "T",
    artist: "A",
    durationSec: 10,
    source: "local",
    storageKey: "https://x.public.blob.vercel-storage.com/t.mp3",
    mimeType: "audio/mpeg",
    thumbnailUrl: null,
    playPreference: "must", // the pre-sharing column: ignored
    createdAt: new Date(0),
    hotCueOverridesJson: '{"1":5}', // ignored too
    tagsJson: '["halloween"]', // tags are shared, so kept
    bpm: null,
    bpmSource: null,
    buildDropPairsJson: null,
    waveformPeaksJson: null,
    lyricalFingerprintJson: null,
  } as unknown as Parameters<typeof toTrackApiResponse>[0];

  it("takes the must / do-not-play mark and hot cues from the reader's own data, not from the shared song", () => {
    const mine = toTrackApiResponse(song, { playPreference: "do-not", hotCueOverridesJson: '{"2":9}' });
    expect(mine.playPreference).toBe("do-not");
    expect(mine.hotCueOverrides).toEqual({ "2": 9 });
    expect(mine.tags).toEqual(["halloween"]);
  });

  it("shows nothing when the reader has set nothing, whatever the shared song's old columns say", () => {
    for (const none of [undefined, {}, { playPreference: null, hotCueOverridesJson: null }]) {
      const r = toTrackApiResponse(song, none);
      expect(r.playPreference).toBeUndefined();
      expect(r.hotCueOverrides).toBeUndefined();
    }
  });

  it("ignores a value that is not a real mark", () => {
    expect(toTrackApiResponse(song, { playPreference: "maybe" }).playPreference).toBeUndefined();
  });
});

describe("the file's own tags", () => {
  const tagged = { tagBpm: 118, tagKey: "G# minor", tagCamelotKey: "1A" } as const;

  it("sends them beside the measurement, which stays as it was", () => {
    const res = toTrackApiResponse(makePrismaTrack({ ...tagged, bpm: 77, bpmConfidence: 0.39 }));
    expect(res.fileTags).toEqual({ bpm: 118, key: "G# minor", camelotKey: "1A" });
    expect(res.analysis?.bpm).toBe(77);
    expect(res.analysis?.camelotKey).toBeNull();
  });

  it("sends them for a song nobody has played, without making it look analysed", () => {
    const res = toTrackApiResponse(makePrismaTrack(tagged));
    expect(res.fileTags?.bpm).toBe(118);
    expect(res.analysis).toBeNull();
  });

  it("sends them on a playlist's songs too", () => {
    expect(toTrackSummary(makePrismaTrack(tagged)).fileTags).toEqual({ bpm: 118, key: "G# minor", camelotKey: "1A" });
  });

  it("sends only what the file has", () => {
    expect(toTrackApiResponse(makePrismaTrack({ tagBpm: 100 })).fileTags).toEqual({ bpm: 100 });
    expect(toTrackApiResponse(makePrismaTrack({ tagKey: "A minor", tagCamelotKey: "8A" })).fileTags).toEqual({ key: "A minor", camelotKey: "8A" });
    expect(toTrackApiResponse(makePrismaTrack()).fileTags).toBeUndefined();
  });

  it("sends what the admin set by hand in place of the tag, for that field", () => {
    for (const res of [toTrackApiResponse(makePrismaTrack({ ...tagged, bpm: 120, bpmSource: "manual-tempo" })), toTrackSummary(makePrismaTrack({ ...tagged, bpm: 120, bpmSource: "manual-tempo" }))]) {
      expect(res.handSet).toEqual({ bpm: 120 });
      expect(res.fileTags).toEqual({ key: "G# minor", camelotKey: "1A" });
    }
  });

  it("sends no tempo tag for a tempo-change edit", () => {
    expect(toTrackApiResponse(makePrismaTrack({ ...tagged, title: "Song (Transition 125-96)" })).fileTags).toEqual({ key: "G# minor", camelotKey: "1A" });
  });

  it("does not call a song analysed because its tempo was set by hand before anybody played it", () => {
    const res = toTrackApiResponse(makePrismaTrack({ bpm: 120, bpmSource: "manual-tempo" }));
    expect(res.analysis).toBeNull();
    expect(res.handSet).toEqual({ bpm: 120 });
    // Nor when what is saved under it is the empty stand-in of a failed analysis: the hand value's confidence must not vouch for its beat anchor.
    expect(toTrackApiResponse(makePrismaTrack({ bpm: 120, bpmConfidence: 1, bpmSource: "manual-tempo", waveformPeaksJson: "[]" })).analysis).toBeNull();
    expect(toTrackApiResponse(makePrismaTrack({ bpm: 120, bpmSource: "manual-tempo", waveformPeaksJson: "[0.5]" })).analysis?.bpm).toBe(120);
  });
});
