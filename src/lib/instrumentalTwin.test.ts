import { describe, expect, it } from "vitest";
import { bridgeEnergy, bridgeHoldsQueue, findInstrumentalTwin, planTwinBridge, primaryArtistKey, reviewBridge, songKey, twinHoldEndSec, twinReadout, twinTempoMatches, TWIN_END_ROOM_SEC, TWIN_MIN_ROOM_SEC, type TwinBridge } from "./instrumentalTwin";
import type { BridgeSide } from "./instrumentalBridge";
import type { TrackAnalysis } from "./audio-analysis";
import type { Track } from "@/types/music";

function analysis(bpm: number, camelot: string | null, over: Partial<TrackAnalysis> = {}): TrackAnalysis {
  return { bpm, bpmConfidence: 0.9, beatGridOffsetSec: 0, energyOnsetSec: 0, key: null, keyConfidence: 0.8, camelotKey: camelot, breakdownAtSec: null, dropAtSec: null, buildDropPairs: [], waveformPeaks: [], fallback: false, ...over };
}
let n = 0;
const track = (title: string, artist: string, over: Partial<Track> = {}): Track => ({ id: `t${++n}`, title, artist, durationSec: 200, addedAt: 0, source: "local", sourceUrl: `x/${n}`, ...over }) as Track;
const side = (t: Track, bpm: number, camelot: string | null = "8A", energy: number | null = 0.6): BridgeSide => ({ track: t, analysis: analysis(bpm, camelot), energy, stemsReady: false });

describe("songKey: the same song under any edit", () => {
  it("drops edit tags, brackets, the word instrumental and punctuation", () => {
    expect(songKey("Thumbs (Intro Clean)")).toBe("thumbs");
    expect(songKey("Thumbs (Instrumental)")).toBe("thumbs");
    expect(songKey("Simon Says (Quick Hit Clean)")).toBe(songKey("Simon Says (Instrumental)"));
    expect(songKey("Pop Dat Thang - Instrumental")).toBe("pop dat thang");
    expect(songKey("A Bar Song (Tipsy) (INSTRUMENTAL) [4K]")).toBe("a bar song tipsy");
    expect(songKey("A Bar Song (Tipsy) (INSTRUMENTAL) _4K_")).toBe(songKey("A Bar Song (Tipsy) (Quick Hit Clean)"));
    expect(songKey("Disturbia (Rob Rivera Acapella Intro)")).toBe("disturbia");
    expect(songKey("Perro Negro (Dirty Short Edit)")).toBe("perro negro");
    expect(songKey("03' Bonnie & Clyde (Dirty)")).toBe("03 bonnie clyde");
  });

  it("keeps different songs apart", () => {
    expect(songKey("Thumbs")).not.toBe(songKey("Thumb War"));
  });

  it("ignores the DJ-pool tags seen in the library and a file's copy number", () => {
    for (const edit of ["(Acappella)", "(Muzik Junkies Party Starter)", "(Snip Hitz)", "(1)"]) expect(songKey(`Song ${edit}`), edit).toBe("song");
  });

  it("keeps who remixed or reworked a song, so it only matches that version's own instrumental", () => {
    expect(songKey("Perro Negro (Los Dutis Remix) (Dirty Short Edit)")).toBe("perro negro los dutis remix");
    expect(songKey("Perro Negro (Los Dutis Remix Instrumental)")).toBe(songKey("Perro Negro (Los Dutis Remix) (Clean)"));
    expect(songKey("Perro Negro (Los Dutis Remix)")).not.toBe(songKey("Perro Negro (Instrumental)"));
    for (const version of ["(Dennis Blaze Refunk)", "(DJ Nasa ReWork)", "(Redrum)", "(Bootleg)"]) expect(songKey(`Song ${version}`), version).not.toBe("song");
  });

  it("counts a VIP version or a named mix as someone's version, but not a plain cut of a mix", () => {
    for (const version of ["(VIP)", "(VIP Mix)", "(DJ Nasa VIP Edit)", "(Jersey Club Mix)", "(Kue's French Touch Mix)"]) expect(songKey(`Song ${version}`), version).not.toBe("song");
    for (const cut of ["(Original Mix)", "(Extended Mix)", "(Extended Club Mix)", "(12 Inch Club Mix)", "(Classic 12 Inch Mix)", "(Radio Mix)", "(Final Mix)", "(Clean Mix)"]) expect(songKey(`Song ${cut}`), cut).toBe("song");
    expect(songKey("Song (Jam & Lewis Feel My Bass Mix) (Clean Radio Edit)")).toBe(songKey("Song (Jam & Lewis Feel My Bass Mix) (Instrumental)"));
    expect(songKey("Song (Jersey Club Mix) (Dirty Extended)")).not.toBe(songKey("Song (Instrumental)"));
  });

  it("keeps part numbers and reprises, which are different tunes, wherever they are written", () => {
    expect(songKey("Song (Part 1)")).not.toBe(songKey("Song (Part 2) (Instrumental)"));
    expect(songKey("Song (Pt. 1)")).not.toBe(songKey("Song (Pt. 2)"));
    expect(songKey("Song (Reprise)")).not.toBe(songKey("Song"));
    expect(songKey("Song Vol. 2 (Clean)")).not.toBe(songKey("Song Vol. 3 (Instrumental)"));
    expect(songKey("Song (Part 2 Dirty)")).toBe(songKey("Song (Part 2) (Instrumental)"));
    expect(songKey("Stay (Don't Go Away) (Clean)")).not.toBe(songKey("Stay (Instrumental)"));
  });
});

describe("primaryArtistKey", () => {
  it("is the first artist of the credit, so small spelling differences after it do not matter", () => {
    expect(primaryArtistKey("Justin Bieber ft Nicki Minaj")).toBe(primaryArtistKey("Justin Bieber ft Nicki M"));
    expect(primaryArtistKey("Sabrina Carpenter")).toBe("sabrina carpenter");
    expect(primaryArtistKey("Jay-Z ft Beyonce")).toBe("jay z");
  });
});

describe("findInstrumentalTwin", () => {
  const song = track("Thumbs (Intro Clean)", "Sabrina Carpenter", { durationSec: 228 });
  const twin = track("Thumbs (Instrumental)", "Sabrina Carpenter", { durationSec: 217 });

  it("finds the same song's instrumental by title and artist", () => {
    expect(findInstrumentalTwin(song, [track("Other", "X"), twin, song])).toBe(twin);
  });

  it("does not match another artist's song of the same name, another song, or the song itself", () => {
    expect(findInstrumentalTwin(song, [track("Thumbs (Instrumental)", "Someone Else")])).toBeNull();
    expect(findInstrumentalTwin(song, [track("Thumbs Up (Instrumental)", "Sabrina Carpenter")])).toBeNull();
    expect(findInstrumentalTwin(song, [song])).toBeNull();
  });

  it("does not match songs by title alone when the artist is unknown", () => {
    const untagged = track("Home", "Unknown Artist");
    expect(findInstrumentalTwin(untagged, [track("Home (Instrumental)", "Unknown Artist")])).toBeNull();
    expect(findInstrumentalTwin(track("Home", "Unknown"), [track("Home (Instrumental)", "Unknown")])).toBeNull();
  });

  it("is null for a song that is itself an instrumental", () => {
    expect(findInstrumentalTwin(twin, [song, twin])).toBeNull();
  });

  it("skips a twin that is Do-Not-Play or Halloween music", () => {
    expect(findInstrumentalTwin(song, [{ ...twin, playPreference: "do-not" }])).toBeNull();
    expect(findInstrumentalTwin(song, [{ ...twin, tags: ["halloween"] }])).toBeNull();
  });

  it("takes the one closest in length when there are several", () => {
    const far = track("Thumbs (Instrumental)", "Sabrina Carpenter", { durationSec: 120 });
    expect(findInstrumentalTwin(song, [far, twin])).toBe(twin);
  });

  it("knows an instrumental by its score as well as its title", () => {
    const scored = track("Thumbs", "Sabrina Carpenter", { id: "scored" });
    expect(findInstrumentalTwin(song, [scored], (t) => (t.id === "scored" ? 0.9 : null))).toBe(scored);
  });
});

describe("twinTempoMatches", () => {
  it("accepts the song's own tempo, with the octave folded, and refuses a different one or an unknown one", () => {
    expect(twinTempoMatches(120, 121)).toBe(true);
    expect(twinTempoMatches(120, 60)).toBe(true);
    expect(twinTempoMatches(120, 240)).toBe(true);
    expect(twinTempoMatches(120, 128)).toBe(false);
    expect(twinTempoMatches(120, null)).toBe(false);
    expect(twinTempoMatches(0, 120)).toBe(false);
  });
});

describe("planTwinBridge", () => {
  const song = track("Thumbs (Intro Clean)", "Sabrina Carpenter");
  const twin = track("Thumbs (Instrumental)", "Sabrina Carpenter");
  const next = track("Other Song", "Other Artist");
  const base = { library: [song, twin, next], twinBpmOf: () => 100, remainingSec: 90 };

  it("bridges a pair with a big tempo gap through the song's own instrumental", () => {
    const plan = planTwinBridge({ ...base, a: side(song, 100), b: side(next, 112) });
    expect(plan?.twin).toBe(twin);
    expect(plan?.holdBars).toBe(4);
    expect(plan?.reasons).toEqual([{ kind: "bpm-gap", bpmDelta: 12 }]);
    expect(plan?.readout).toContain("Thumbs (Intro Clean) → its instrumental (4 bars) → Other Song");
    expect(plan?.readout).toContain("tempo gap of 12 BPM");
  });

  it("passes over an instrumental without a fitting tempo, even the one closest in length", () => {
    const close = track("Thumbs (Instrumental)", "Sabrina Carpenter", { durationSec: 201 });
    const fits = track("Thumbs (Instrumental)", "Sabrina Carpenter", { durationSec: 230 });
    const plan = planTwinBridge({ ...base, library: [song, close, fits, next], twinBpmOf: (t) => (t.id === fits.id ? 100 : null), a: side(song, 100), b: side(next, 112) });
    expect(plan?.twin).toBe(fits);
  });

  it("counts the twin's bars in the playing song's octave, so a half or double reading does not change the hold", () => {
    for (const reading of [50, 100, 200]) expect(planTwinBridge({ ...base, twinBpmOf: () => reading, a: side(song, 100), b: side(next, 112) })?.twinBpm, String(reading)).toBeCloseTo(100);
  });

  it("holds the instrumental longer across a large gap", () => {
    expect(planTwinBridge({ ...base, a: side(song, 100), b: side(next, 140) })?.holdBars).toBe(8);
  });

  it("does nothing for a pair that mixes fine", () => {
    expect(planTwinBridge({ ...base, a: side(song, 100), b: side(next, 102) })).toBeNull();
  });

  it("does nothing without a twin, with a twin of another tempo, or with an unknown one", () => {
    expect(planTwinBridge({ ...base, library: [song, next], a: side(song, 100), b: side(next, 112) })).toBeNull();
    expect(planTwinBridge({ ...base, twinBpmOf: () => 128, a: side(song, 100), b: side(next, 112) })).toBeNull();
    expect(planTwinBridge({ ...base, twinBpmOf: () => null, a: side(song, 100), b: side(next, 112) })).toBeNull();
  });

  it("needs room: not when the song is nearly over", () => {
    expect(planTwinBridge({ ...base, remainingSec: TWIN_MIN_ROOM_SEC - 1, a: side(song, 100), b: side(next, 112) })).toBeNull();
    expect(planTwinBridge({ ...base, remainingSec: TWIN_MIN_ROOM_SEC, a: side(song, 100), b: side(next, 112) })).not.toBeNull();
  });

  it("does not bridge a song whose analysis failed", () => {
    const failed = { ...side(song, 100), analysis: analysis(100, "8A", { fallback: true }) };
    expect(planTwinBridge({ ...base, a: failed, b: side(next, 112) })).toBeNull();
  });

  it("does not bridge on a tempo the app does not trust, the playing song's or the next one's", () => {
    const unsure = (bpm: number) => ({ ...side(song, bpm), analysis: analysis(bpm, "8A", { bpmConfidence: 0.1 }) });
    expect(planTwinBridge({ ...base, a: unsure(100), b: side(next, 112) })).toBeNull();
    expect(planTwinBridge({ ...base, a: side(song, 100), b: { ...side(next, 112), analysis: analysis(112, "8A", { bpmConfidence: 0.1 }) } })).toBeNull(); // no gap to speak of
  });

  it("does not bridge an instrumental, or into the twin itself", () => {
    expect(planTwinBridge({ ...base, a: side(twin, 100), b: side(next, 112) })).toBeNull();
    expect(planTwinBridge({ ...base, a: side(song, 100), b: side(twin, 112) })).toBeNull();
  });
});

describe("bridgeEnergy", () => {
  it("is unknown for a failed analysis or one with no waveform, never zero", () => {
    expect(bridgeEnergy({ fallback: true, waveformPeaks: [0.5] })).toBeNull();
    expect(bridgeEnergy({ fallback: false, waveformPeaks: [] })).toBeNull();
    expect(bridgeEnergy({ fallback: false, waveformPeaks: [0.2, 0.4] })).toBeCloseTo(0.3);
  });
});

const bridge: TwinBridge = { aId: "a", twinId: "t", bId: "b", holdBars: 4, twinBpm: 100, morphStartSec: null, twinUrl: "u", twinWasAfter: null };

describe("reviewBridge: what a skip or a re-order does to a bridge", () => {
  it("stands while A plays with its twin next, and while the twin plays with B next", () => {
    expect(reviewBridge(bridge, "a", "t")).toEqual({ bridge, removeTwin: false });
    expect(reviewBridge(bridge, "t", "b")).toEqual({ bridge, removeTwin: false });
  });

  it("ends when the switch (or Auto-DJ) is turned off before the twin plays, and lets a twin already playing finish", () => {
    expect(reviewBridge(bridge, "a", "t", false)).toEqual({ bridge: null, removeTwin: true });
    expect(reviewBridge(bridge, "t", "b", false)).toEqual({ bridge, removeTwin: false });
  });

  it("takes a new destination when something else is put next while the twin plays", () => {
    expect(reviewBridge(bridge, "t", "c")).toEqual({ bridge: { ...bridge, bId: "c" }, removeTwin: false });
  });

  it("ends and takes the twin back out when the twin is no longer next while A plays", () => {
    expect(reviewBridge(bridge, "a", "c")).toEqual({ bridge: null, removeTwin: true });
  });

  it("ends once the next song is playing, or anything else is, and takes out a twin left in the queue", () => {
    expect(reviewBridge(bridge, "b", "c")).toEqual({ bridge: null, removeTwin: true });
    expect(reviewBridge(bridge, "x", "y")).toEqual({ bridge: null, removeTwin: true });
  });
});

describe("twinReadout", () => {
  it("names both songs, with the reasons when they are given", () => {
    expect(twinReadout("A", 4, "B", [{ kind: "bpm-gap", bpmDelta: 12 }])).toBe("A → its instrumental (4 bars) → B · tempo gap of 12 BPM");
    expect(twinReadout("A", 8, "C")).toBe("A → its instrumental (8 bars) → C");
  });
});

describe("bridgeHoldsQueue", () => {
  it("holds the front of the queue while A or the twin plays, not after", () => {
    expect(bridgeHoldsQueue(bridge, "a")).toBe(true);
    expect(bridgeHoldsQueue(bridge, "t")).toBe(true);
    expect(bridgeHoldsQueue(bridge, "b")).toBe(false);
    expect(bridgeHoldsQueue(null, "a")).toBe(false);
  });
});

describe("twinHoldEndSec", () => {
  it("is the hold's bars after the point the twin came in", () => {
    expect(twinHoldEndSec(40, 4, 120, 200)).toBeCloseTo(48);
    expect(twinHoldEndSec(40, 8, 120, 200)).toBeCloseTo(56);
    expect(twinHoldEndSec(40, 4, 0, 200)).toBeCloseTo(48); // no tempo: 120 BPM
  });

  it("gives up near the end of the file, keeping room for the move, and never lies in the past", () => {
    expect(twinHoldEndSec(170, 8, 120, 200)).toBeCloseTo(200 - TWIN_END_ROOM_SEC);
    expect(twinHoldEndSec(190, 4, 120, 200)).toBe(190);
  });
});
