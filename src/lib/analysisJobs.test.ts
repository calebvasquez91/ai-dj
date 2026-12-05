import { describe, expect, it } from "vitest";
import { fallbackAnalysis, type TrackAnalysis } from "@/lib/audio-analysis-core";
import { withFileTags } from "@/lib/fileTagAnalysis";
import type { SongMap } from "@/lib/song-map";
import { analysesStored, pickNextAnalysisJob, tempoChanged, upgradeReplacesSaved, type JobAnalysis, type JobTrack } from "./analysisJobs";

const local = (id: string): JobTrack => ({ id, source: "local" });
const yt = (id: string): JobTrack => ({ id, source: "youtube" });
const done: JobAnalysis = { songMap: null };
const noMap: JobAnalysis = {};

function pick(over: Partial<Parameters<typeof pickNextAnalysisJob<JobTrack>>[0]> = {}) {
  return pickNextAnalysisJob<JobTrack>({
    currentTrack: local("now"),
    queue: [],
    trackAnalysis: {},
    inFlightId: null,
    ...over,
  });
}

describe("pickNextAnalysisJob", () => {
  it("starts a fresh analysis for the playing track first", () => {
    const job = pick({ queue: [local("a")] });
    expect(job).toEqual({ track: local("now"), kind: "fresh" });
  });

  it("then works down the queue in order", () => {
    const job = pick({ queue: [local("a"), local("b")], trackAnalysis: { now: done } });
    expect(job?.track.id).toBe("a");
  });

  it("upgrades persisted analysis that has no song map, but not one that tried and found none, or already has one", () => {
    expect(pick({ trackAnalysis: { now: noMap } })).toEqual({ track: local("now"), kind: "upgrade" });
    expect(pick({ trackAnalysis: { now: { songMap: null } } })).toBeNull();
    expect(pick({ trackAnalysis: { now: { songMap: { beats: [] } } } })).toBeNull();
  });

  it("does nothing while a job is in flight (one at a time)", () => {
    expect(pick({ inFlightId: "now" })).toBeNull();
    expect(pick({ inFlightId: "something-else", queue: [local("a")] })).toBeNull();
  });

  it("returns null when everything in the window is done", () => {
    expect(pick({ queue: [local("a")], trackAnalysis: { now: done, a: done } })).toBeNull();
  });

  it("skips YouTube tracks without letting them use up the window", () => {
    // three YouTube tracks sit between the playing track and the next local one: it must still be found
    const job = pick({ queue: [yt("y1"), yt("y2"), yt("y3"), local("a")], trackAnalysis: { now: done } });
    expect(job?.track.id).toBe("a");
  });

  it("ignores a playing YouTube track", () => {
    const job = pick({ currentTrack: yt("ytnow"), queue: [local("a")] });
    expect(job?.track.id).toBe("a");
  });

  it("only looks `ahead` local tracks past the playing one", () => {
    const queue = [local("a"), local("b"), local("c"), local("d")];
    const allDoneButFourth = { now: done, a: done, b: done, c: done };
    expect(pick({ queue, trackAnalysis: allDoneButFourth, ahead: 3 })).toBeNull(); // d is the 4th ahead: not yet
    expect(pick({ queue, trackAnalysis: allDoneButFourth, ahead: 4 })?.track.id).toBe("d");
  });

  it("does not walk a huge queue looking for locals", () => {
    const queue = [...Array.from({ length: 500 }, (_, i) => yt("y" + i)), local("far")];
    expect(pick({ queue, trackAnalysis: { now: done } })).toBeNull();
    expect(pick({ queue, trackAnalysis: { now: done }, scanLimit: 1000 })?.track.id).toBe("far");
  });

  it("works through requested tracks only once the playing window is done, fresh only", () => {
    expect(pick({ queue: [local("a")], requested: [local("added")] })).toEqual({ track: local("now"), kind: "fresh" });
    const windowDone = { now: done, a: done };
    expect(pick({ queue: [local("a")], trackAnalysis: windowDone, requested: [local("added")] })).toEqual({
      track: local("added"),
      kind: "fresh",
    });
    // already analysed (even without a song map): not upgraded, since nobody is waiting on it
    expect(pick({ queue: [local("a")], trackAnalysis: { ...windowDone, added: noMap }, requested: [local("added")] })).toBeNull();
  });

  it("skips requested YouTube tracks", () => {
    expect(pick({ trackAnalysis: { now: done }, requested: [yt("v"), local("added")] })).toEqual({ track: local("added"), kind: "fresh" });
    expect(pick({ trackAnalysis: { now: done }, requested: [yt("v")] })).toBeNull();
  });

  it("handles nothing playing and an empty queue", () => {
    expect(pick({ currentTrack: null, queue: [local("a")] })?.track.id).toBe("a");
    expect(pick({ currentTrack: null, queue: [] })).toBeNull();
  });

  it("does not mutate its inputs", () => {
    const queue = [local("a")];
    const analysis = { now: done };
    pick({ queue, trackAnalysis: analysis });
    expect(queue).toHaveLength(1);
    expect(analysis).toEqual({ now: done });
  });
});

describe("upgradeReplacesSaved", () => {
  const real = (over: Partial<TrackAnalysis>): TrackAnalysis => ({ ...fallbackAnalysis(), waveformPeaks: [0.5], fallback: false, songMap: {} as SongMap, ...over });
  const saved = real({ bpm: 100, bpmConfidence: 1 });
  const fresh = real({ bpm: 124, bpmConfidence: 0.8 });

  it("replaces a saved measurement the fresh run disagrees with, when that run has a beat map", () => {
    expect(upgradeReplacesSaved(saved, fresh, undefined)).toBe(true);
    expect(upgradeReplacesSaved(fresh, fresh, undefined)).toBe(false);
    expect(upgradeReplacesSaved(saved, { ...fresh, songMap: null }, undefined)).toBe(false);
  });

  it("compares measurements, not a tag laid over the saved one", () => {
    expect(upgradeReplacesSaved(withFileTags(fresh, { fileTags: { bpm: 90 } }), fresh, undefined)).toBe(false);
  });

  it("leaves a song whose tempo was set by hand: the saved number is not a measurement to compare with", () => {
    expect(upgradeReplacesSaved(saved, fresh, 100)).toBe(false);
  });

  it("replaces the stand-in of a failed analysis with any real reading, a weak tempo or no beat map included", () => {
    const standIn = { ...fallbackAnalysis(), fallback: false };
    const weak = real({ bpm: 120, bpmConfidence: 0.05, fallback: true, songMap: null });
    expect(upgradeReplacesSaved(standIn, weak, undefined)).toBe(true);
    expect(upgradeReplacesSaved(withFileTags(standIn, { fileTags: { bpm: 95 } }), weak, undefined)).toBe(true);
    expect(upgradeReplacesSaved(standIn, fallbackAnalysis(), undefined)).toBe(false);
  });
});

describe("tempoChanged", () => {
  it("replaces a persisted 60 with a fresh 120 (the old estimator's octave error)", () => {
    expect(tempoChanged({ bpm: 60, bpmConfidence: 0.45 }, { bpm: 119.9, bpmConfidence: 0.88 })).toBe(true);
  });

  it("replaces a low-confidence fallback 120 with a measured 121", () => {
    expect(tempoChanged({ bpm: 120, bpmConfidence: 0.04 }, { bpm: 120.9, bpmConfidence: 0.69 })).toBe(true);
  });

  it("leaves an unchanged reading alone, so a session does not re-save every track", () => {
    expect(tempoChanged({ bpm: 120, bpmConfidence: 0.7 }, { bpm: 120.4, bpmConfidence: 0.72 })).toBe(false);
  });

  it("never replaces a saved reading with a run that fell back to the neutral tempo", () => {
    expect(tempoChanged({ bpm: 60, bpmConfidence: 0.45 }, { bpm: 120, bpmConfidence: 0, fallback: true })).toBe(false);
  });

  it("takes a fresh tempo when nothing usable was saved", () => {
    expect(tempoChanged({ bpm: 0, bpmConfidence: 0 }, { bpm: 128, bpmConfidence: 0.5 })).toBe(true);
  });
});

describe("analysesStored", () => {
  it("is true only once every song has a stored analysis", () => {
    expect(analysesStored({}, ["a", "b"])).toBe(false);
    expect(analysesStored({ a: {} }, ["a", "b"])).toBe(false);
    expect(analysesStored({ a: {}, b: {} }, ["a", "b"])).toBe(true);
  });

  it("counts a stored failure fallback as analysed (the pair has been read, there is just nothing usable)", () => {
    expect(analysesStored({ a: { bpm: 0 }, b: { bpm: 0 } }, ["a", "b"])).toBe(true);
  });

  it("is true for no songs", () => {
    expect(analysesStored({}, [])).toBe(true);
  });
});
