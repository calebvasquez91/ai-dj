import { describe, expect, it } from "vitest";
import { HOLD_TO_PICK_MS, PAD_COUNT, assignPad, clearPad, emptyPads, filterSounds, padOfSound, parsePads, parseRecord, prunePads, recordLabel, swapPads } from "./djBoardPads";

describe("the turntable disc's record", () => {
  it("reads a saved sound id back, and the built-in record (null) for nothing, nonsense or the wrong type", () => {
    expect(parseRecord(JSON.stringify("fx-1"))).toBe("fx-1");
    expect(parseRecord(null)).toBeNull();
    expect(parseRecord("")).toBeNull();
    expect(parseRecord("not json")).toBeNull();
    expect(parseRecord("5")).toBeNull();
    expect(parseRecord('["a"]')).toBeNull();
    expect(parseRecord('""')).toBeNull();
  });
});

describe("the label under the turntable disc", () => {
  const base = { record: "fx", name: "Siren", usable: true, inUse: "fx", status: "ready" as const };

  it("names the sound when it is really on the platter", () => {
    expect(recordLabel(base)).toBe("Siren");
  });

  it("says Built-in record when no sound was dropped, or the dropped one is not in the library", () => {
    expect(recordLabel({ ...base, record: null, inUse: null })).toBe("Built-in record");
    expect(recordLabel({ ...base, name: undefined, inUse: null })).toBe("Built-in record");
  });

  it("says so when the sound is not for this playlist, instead of naming a sound the disc is not playing", () => {
    expect(recordLabel({ ...base, usable: false, inUse: null })).toBe("Built-in record (Siren is not for this playlist)");
  });

  it("says so when the sound would not load", () => {
    expect(recordLabel({ ...base, inUse: null, status: "failed" })).toBe("Built-in record (Siren would not load)");
  });

  it("says it is loading while the sound decodes", () => {
    expect(recordLabel({ ...base, inUse: null, status: "loading" })).toBe("Loading Siren\u2026");
    expect(recordLabel({ ...base, inUse: "other", status: "ready" })).toBe("Loading Siren\u2026"); // another record is still on while this one is fetched
  });
});

describe("the DJ board's pads", () => {
  it("starts with PAD_COUNT empty pads, at least four", () => {
    expect(PAD_COUNT).toBeGreaterThanOrEqual(4);
    expect(emptyPads()).toEqual(Array.from({ length: PAD_COUNT }, () => null));
  });

  it("assigns a sound to a pad, replacing what was there, without changing its input", () => {
    const pads = emptyPads();
    const a = assignPad(pads, 1, "fx-a");
    expect(a[1]).toBe("fx-a");
    expect(pads[1]).toBeNull();
    expect(assignPad(a, 1, "fx-b")[1]).toBe("fx-b");
  });

  it("moves a sound that is already on another pad instead of putting it on two", () => {
    const a = assignPad(assignPad(emptyPads(), 0, "fx-a"), 2, "fx-a");
    expect(a[0]).toBeNull();
    expect(a[2]).toBe("fx-a");
  });

  it("ignores a pad that does not exist or an empty sound id", () => {
    const pads = assignPad(emptyPads(), 0, "fx-a");
    expect(assignPad(pads, PAD_COUNT, "fx-b")).toBe(pads);
    expect(assignPad(pads, -1, "fx-b")).toBe(pads);
    expect(assignPad(pads, 1, "")).toBe(pads);
  });

  it("swaps two pads, and does nothing for the same pad or a pad that does not exist", () => {
    const pads = assignPad(assignPad(emptyPads(), 0, "fx-a"), 1, "fx-b");
    const swapped = swapPads(pads, 0, 1);
    expect(swapped.slice(0, 2)).toEqual(["fx-b", "fx-a"]);
    expect(swapPads(pads, 0, 0)).toBe(pads);
    expect(swapPads(pads, 0, PAD_COUNT)).toBe(pads);
    expect(swapPads(pads, 0, 3)[3]).toBe("fx-a"); // onto an empty pad it simply moves
    expect(swapPads(pads, 0, 3)[0]).toBeNull();
  });

  it("clears a pad, and leaves an already empty one alone", () => {
    const pads = assignPad(emptyPads(), 2, "fx-a");
    expect(clearPad(pads, 2)[2]).toBeNull();
    const empty = emptyPads();
    expect(clearPad(empty, 2)).toBe(empty);
    expect(clearPad(pads, 99)).toBe(pads);
  });

  it("reads saved pads back, and gives an empty board for nothing, nonsense or the wrong shape", () => {
    expect(parsePads(JSON.stringify(["a", null, "b", null]))).toEqual(["a", null, "b", null]);
    expect(parsePads(null)).toEqual(emptyPads());
    expect(parsePads("not json")).toEqual(emptyPads());
    expect(parsePads('{"a":1}')).toEqual(emptyPads());
    expect(parsePads("5")).toEqual(emptyPads());
  });

  it("cuts a short saved list to PAD_COUNT, drops a long one's extras, empties non-text entries and keeps a repeated sound on its first pad only", () => {
    expect(parsePads(JSON.stringify(["a"]))).toEqual(["a", ...Array.from({ length: PAD_COUNT - 1 }, () => null)]);
    expect(parsePads(JSON.stringify(Array.from({ length: PAD_COUNT + 3 }, (_, i) => `s${i}`)))).toHaveLength(PAD_COUNT);
    expect(parsePads(JSON.stringify([1, "", {}, "ok"]))).toEqual([null, null, null, "ok"]);
    expect(parsePads(JSON.stringify(["a", "a", "b"]))).toEqual(["a", null, "b", null]);
  });

  it("empties the pads whose sound is gone from the library, and returns the same list when none is", () => {
    const pads = assignPad(assignPad(emptyPads(), 0, "here"), 1, "gone");
    expect(prunePads(pads, new Set(["here"]))).toEqual(["here", null, null, null]);
    expect(prunePads(pads, new Set(["here", "gone"]))).toBe(pads);
  });

  it("empties nothing from an empty library: that is a library that failed to load, and the layout must survive it", () => {
    const pads = assignPad(assignPad(emptyPads(), 0, "a"), 1, "b");
    expect(prunePads(pads, new Set())).toBe(pads);
  });
});

describe("the list of sounds shown when a pad is held", () => {
  const sound = (id: string, name: string, category: string, tags: string[] = []) => ({ id, name, category, tags });
  const library = [sound("c", "Siren", "effect", ["alarm"]), sound("a", "Air horn", "effect", ["Loud"]), sound("b", "Vinyl crackle", "background"), sound("d", "Riser", "transition", ["build"])];

  it("lists every sound in name order when nothing is filtered", () => {
    expect(filterSounds(library, "all", "").map((f) => f.id)).toEqual(["a", "d", "c", "b"]);
  });

  it("keeps only the chosen type", () => {
    expect(filterSounds(library, "effect", "").map((f) => f.id)).toEqual(["a", "c"]);
    expect(filterSounds(library, "loop", "")).toEqual([]);
  });

  it("matches the search words against names and tags, in any case", () => {
    expect(filterSounds(library, "all", "  AIR ").map((f) => f.id)).toEqual(["a"]);
    expect(filterSounds(library, "all", "alarm").map((f) => f.id)).toEqual(["c"]);
    expect(filterSounds(library, "all", "loud").map((f) => f.id)).toEqual(["a"]);
    expect(filterSounds(library, "effect", "vinyl")).toEqual([]);
  });

  it("does not change the library it is given", () => {
    const copy = [...library];
    filterSounds(library, "all", "");
    expect(library).toEqual(copy);
  });

  it("says which pad holds a sound", () => {
    expect(padOfSound(["x", null, "y", null], "y")).toBe(2);
    expect(padOfSound(["x", null, "y", null], "z")).toBe(-1);
  });

  it("holds a pad for a moment, not a tap", () => {
    expect(HOLD_TO_PICK_MS).toBeGreaterThan(250);
    expect(HOLD_TO_PICK_MS).toBeLessThan(800);
  });
});
