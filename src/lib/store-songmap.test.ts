import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrackAnalysis } from "./audio-analysis";
import type { SongMap } from "./song-map";

const sync = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, status: 200, data: null })));
vi.mock("@/lib/syncRequest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/syncRequest")>();
  return { ...actual, syncRequest: sync };
});

import { useStore } from "./store";

const songMap: SongMap = {
  version: 1,
  durationSec: 60,
  bpm: 120,
  tempoConfidence: 0.9,
  beatsPerBar: 4,
  beats: [0.5, 1, 1.5],
  downbeatPhase: 0,
  downbeatConfidence: 0.9,
  downbeats: [0.5],
  phrases: { bars8: [], bars16: [], bars32: [], confidence: 0 },
  sections: [],
};

function analysis(over: Partial<TrackAnalysis> = {}): TrackAnalysis {
  return {
    bpm: 120,
    bpmConfidence: 0.8,
    beatGridOffsetSec: 0,
    energyOnsetSec: 0,
    key: null,
    keyConfidence: 0,
    camelotKey: null,
    breakdownAtSec: null,
    dropAtSec: null,
    buildDropPairs: [],
    waveformPeaks: [],
    fallback: false,
    ...over,
  };
}

beforeEach(() => {
  sync.mockClear();
  useStore.setState({ trackAnalysis: {} });
});

describe("song map in the store", () => {
  it("keeps the song map in memory but out of the request that persists the analysis", () => {
    useStore.getState().setTrackAnalysis("t1", analysis({ songMap }));
    expect(useStore.getState().trackAnalysis.t1.songMap).toEqual(songMap);
    expect(sync).toHaveBeenCalledTimes(1);
    const [url, init] = sync.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toBe("/api/tracks/t1");
    const sent = JSON.parse(init.body) as { analysis: Record<string, unknown> };
    expect("songMap" in sent.analysis).toBe(false);
    expect(sent.analysis.bpm).toBe(120);
  });

  it("setTrackSongMap adds the map without touching the persisted numbers or the server", () => {
    useStore.getState().setTrackAnalysis("t1", analysis({ bpm: 98 }));
    sync.mockClear();
    useStore.getState().setTrackSongMap("t1", songMap);
    const stored = useStore.getState().trackAnalysis.t1;
    expect(stored.songMap).toEqual(songMap);
    expect(stored.bpm).toBe(98);
    expect(sync).not.toHaveBeenCalled();
  });

  it("setTrackSongMap(null) records 'tried, nothing usable' so it is not retried", () => {
    useStore.getState().setTrackAnalysis("t1", analysis());
    useStore.getState().setTrackSongMap("t1", null);
    expect(useStore.getState().trackAnalysis.t1.songMap).toBeNull();
  });

  it("setTrackSongMap does nothing for a track that has no analysis yet", () => {
    useStore.getState().setTrackSongMap("ghost", songMap);
    expect(useStore.getState().trackAnalysis.ghost).toBeUndefined();
  });
});
