import { describe, expect, it } from "vitest";
import {
  musicEditColumns,
  isMissingText,
  missingAnyWhere,
  missingFields,
  musicOrderBy,
  orderByCamelot,
  orderByTempo,
  shownBpm,
  shownCamelot,
  sortsInMemory,
  musicWhere,
  parseKeyInput,
  parseMusicEdit,
  parseMusicQuery,
  splitTagInput,
  toMusicRow,
  type MusicSongRow,
  type TempoKeyRow,
} from "./adminMusic";
import { trustedCamelot } from "./camelot";
import { HAND_SET_CONFIDENCE } from "./songTempoKey";

describe("parseMusicQuery", () => {
  it("falls back to sane defaults", () => {
    expect(parseMusicQuery(new URLSearchParams())).toEqual({ q: "", page: 1, pageSize: 50, sort: "artist", dir: "asc", missing: false });
  });

  it("clamps everything it is given, trusting none of it", () => {
    const q = parseMusicQuery(new URLSearchParams({ q: "  daddy yankee  ", page: "-3", pageSize: "100000", sort: "password", dir: "desc", missing: "1" }));
    expect(q).toEqual({ q: "daddy yankee", page: 1, pageSize: 50, sort: "artist", dir: "desc", missing: true });
    expect(parseMusicQuery(new URLSearchParams({ page: "7", pageSize: "100", sort: "plays" }))).toMatchObject({ page: 7, pageSize: 100, sort: "plays" });
    expect(parseMusicQuery(new URLSearchParams({ page: "2.5" })).page).toBe(1);
  });
});

describe("missing info", () => {
  it("counts blanks and placeholder names as missing", () => {
    for (const v of ["", "Unknown", "unknown artist", "Unknown Artist", "Untitled", null, undefined]) expect(isMissingText(v), String(v)).toBe(true);
    expect(isMissingText("Selena")).toBe(false);
    expect(isMissingText("Unknown Mortal Orchestra")).toBe(false);
    // A real name that merely looks short is not a placeholder.
    expect(isMissingText("NA")).toBe(false);
  });

  it("is the same test the database filter makes, so the marks, the counts and the filter agree", () => {
    const text = JSON.stringify(missingAnyWhere);
    for (const placeholder of ["unknown", "unknown artist", "untitled", "untitled track", "n/a", "-"]) {
      expect(text, placeholder).toContain('"equals":"' + placeholder + '"');
      expect(isMissingText(placeholder)).toBe(true);
    }
    expect(text).not.toContain('"equals":"na"');
  });

  it("lists which of artist, name and genre a song lacks", () => {
    expect(missingFields({ artist: "Selena", title: "Bidi Bidi", genre: "Latin" })).toEqual([]);
    expect(missingFields({ artist: "", title: "Bidi Bidi", genre: null })).toEqual(["artist", "genre"]);
    expect(missingFields({ artist: "Selena", title: "Untitled", genre: "  " })).toEqual(["title", "genre"]);
    expect(missingFields({ artist: "Unknown Artist", title: "Bidi", genre: "Latin" })).toEqual(["artist"]);
  });
});

describe("musicWhere", () => {
  it("is no filter for an empty search", () => {
    expect(musicWhere("", false)).toEqual({});
  });

  it("makes every word match something about the song", () => {
    const where = musicWhere("daddy 95", false) as { AND: { OR: unknown[] }[] };
    expect(where.AND).toHaveLength(2);
    const asText = JSON.stringify(where);
    expect(asText).toContain('"artist":{"contains":"daddy"');
    expect(asText).toContain('"tagsJson":{"contains":"daddy"');
    expect(asText).toContain('"subgenresJson"');
  });

  it("searches a number as a BPM to within half a beat, but not a word", () => {
    const num = JSON.stringify(musicWhere("128", false));
    expect(num).toContain('"bpm":{"gte":127.5,"lte":128.5}');
    expect(JSON.stringify(musicWhere("house", false))).not.toContain('"bpm"');
    expect(JSON.stringify(musicWhere("5", false))).not.toContain('"bpm"');
  });

  it("leaves tags out of a word made of the JSON's own punctuation, so it cannot match every tagged song", () => {
    for (const word of ["[", "]", '"', ",", "\\"]) expect(JSON.stringify(musicWhere(word, false)), word).not.toContain('"tagsJson"');
    expect(JSON.stringify(musicWhere("spooky", false))).toContain('"tagsJson":{"contains":"spooky"');
  });

  it("matches a BPM or key whether it is the file's tag or the app's own", () => {
    const text = JSON.stringify(musicWhere("128", false));
    expect(text).toContain('{"bpm":{"gte":127.5,"lte":128.5}}');
    expect(text).toContain('{"tagBpm":{"gte":127.5,"lte":128.5}}');
    // The saved BPM does not count when it is a failed analysis's stand-in with a tag shown in its place.
    expect(text).toContain('{"AND":[{"bpm":{"gte":127.5,"lte":128.5}},{"OR":[{"bpmConfidence":null},{"bpmConfidence":{"gt":0}},{"tagBpm":null}]}]}');
    const key = JSON.stringify(musicWhere("8A", false));
    expect(key).toContain('{"tagKey":{"contains":"8A"');
    expect(key).toContain('{"tagCamelotKey":{"equals":"8A"');
  });

  it("adds the missing-info filter on top of the search", () => {
    const where = musicWhere("selena", true) as { AND: unknown[] };
    expect(where.AND).toHaveLength(2);
    expect(JSON.stringify(where.AND[1])).toContain('"genreInfo"');
  });

  it("looks at no more than six words", () => {
    expect((musicWhere("a b c d e f g h", false) as { AND: unknown[] }).AND).toHaveLength(6);
  });
});

describe("musicOrderBy", () => {
  it("always ends on the song id so pages never repeat or skip a song", () => {
    for (const sort of ["artist", "title", "genre", "plays", "bpm", "key", "added"] as const) {
      const order = musicOrderBy(sort, "desc");
      expect(order[order.length - 1]).toEqual({ id: "asc" });
    }
  });

  it("leaves the BPM and key sorts to the route (a tag value cannot be ordered with a measured one by the database, and text order puts 10A before 2A)", () => {
    expect(sortsInMemory("key")).toBe(true);
    expect(sortsInMemory("bpm")).toBe(true);
    expect(sortsInMemory("artist")).toBe(false);
    for (const sort of ["bpm", "key"] as const) expect(JSON.stringify(musicOrderBy(sort, "asc"))).not.toMatch(/bpm|camelot/i);
  });

  it("orders the other columns in the database", () => {
    expect(musicOrderBy("genre", "asc")[0]).toEqual({ genreInfo: { genre: { sort: "asc", nulls: "last" } } });
    expect(musicOrderBy("plays", "desc")[0]).toEqual({ playEvents: { _count: "desc" } });
  });
});

describe("orderByCamelot", () => {
  const rows = (codes: (string | null)[]) => codes.map((camelotKey, i) => ({ id: "r" + i, camelotKey }));
  const codes = (list: { camelotKey: string | null }[]) => list.map((r) => r.camelotKey);

  it("orders by the wheel, not as text", () => {
    expect(codes(orderByCamelot(rows(["10A", "2B", "1A", "12B", "2A", "10B", "9A"]), "asc"))).toEqual(["1A", "2A", "2B", "9A", "10A", "10B", "12B"]);
    expect(codes(orderByCamelot(rows(["10A", "2B", "1A"]), "desc"))).toEqual(["10A", "2B", "1A"]);
  });

  it("puts songs with no key last in both directions, and keeps the incoming order for ties", () => {
    const input = rows([null, "3A", "3A", null, "1B"]);
    expect(orderByCamelot(input, "asc").map((r) => r.id)).toEqual(["r4", "r1", "r2", "r0", "r3"]);
    expect(orderByCamelot(input, "desc").map((r) => r.id)).toEqual(["r1", "r2", "r4", "r0", "r3"]);
    expect(orderByCamelot(rows(["bogus", "2A"]), "asc").map((r) => r.camelotKey)).toEqual(["2A", "bogus"]);
  });
});

const columns = (over: Partial<TempoKeyRow> = {}): TempoKeyRow => ({ title: "Song", bpm: null, bpmConfidence: 0.9, bpmSource: null, key: null, camelotKey: null, tagBpm: null, tagKey: null, tagCamelotKey: null, ...over });

describe("the BPM and key the table shows", () => {
  it("is the one the player mixes with", () => {
    expect(shownBpm(columns({ bpm: 120, tagBpm: 128 }))).toBe(128);
    expect(shownBpm(columns({ bpm: 127.6, tagBpm: 128 }))).toBe(127.6);
    expect(shownBpm(columns({ bpm: 120, tagBpm: 128, bpmSource: "manual-tempo" }))).toBe(120);
    expect(shownBpm(columns({ bpm: 120 }))).toBe(120);
    expect(shownBpm(columns({ tagBpm: 128 }))).toBe(128);
    expect(shownBpm(columns())).toBeNull();
    expect(shownCamelot(columns({ camelotKey: "8A", tagCamelotKey: "5B" }))).toBe("5B");
    expect(shownCamelot(columns({ camelotKey: "8A", tagCamelotKey: "5B", bpmSource: "manual-key" }))).toBe("8A");
    expect(shownCamelot(columns({ camelotKey: "8A" }))).toBe("8A");
  });

  it("shows a tempo-change edit's measurement, or its tag while there is nothing else", () => {
    const title = "Song (Transition 120-104)";
    expect(shownBpm(columns({ title, bpm: 120, tagBpm: 104 }))).toBe(120);
    expect(shownBpm(columns({ title, tagBpm: 104 }))).toBe(104);
    // A failed analysis's stand-in is not something else to show.
    expect(shownBpm(columns({ title, bpm: 120, bpmConfidence: 0, tagBpm: 104 }))).toBe(104);
  });

  it("orders by tempo with the shown value, songs with none last in both directions, ties in incoming order", () => {
    const rows = [
      { id: "a", ...columns() },
      { id: "b", ...columns({ tagBpm: 128 }) },
      { id: "c", ...columns({ bpm: 140, tagBpm: 95 }) },
      { id: "d", ...columns({ tagBpm: 95 }) },
      { id: "e", ...columns({ bpm: 100 }) },
    ];
    expect(orderByTempo(rows, "asc").map((r) => r.id)).toEqual(["c", "d", "e", "b", "a"]);
    expect(orderByTempo(rows, "desc").map((r) => r.id)).toEqual(["b", "e", "c", "d", "a"]);
  });
});

describe("toMusicRow", () => {
  const song = (over: Partial<MusicSongRow> = {}): MusicSongRow => ({
    id: "t1",
    artist: "Selena",
    title: "Bidi Bidi Bom Bom",
    bpm: 98.4,
    bpmConfidence: 0.9,
    bpmSource: null,
    key: "A minor",
    camelotKey: "8A",
    tagBpm: null,
    tagKey: null,
    tagCamelotKey: null,
    tagsJson: '["latin","throwback"]',
    durationSec: 200,
    createdAt: new Date("2026-11-19T12:00:00Z"),
    genreInfo: { genre: "Latin", status: "needs-review", subgenresJson: '["Cumbia"]' },
    _count: { playEvents: 3 },
    ...over,
  });

  it("shapes a song for the table", () => {
    expect(toMusicRow(song())).toMatchObject({ id: "t1", genre: "Latin", subgenres: ["Cumbia"], genreStatus: "needs-review", plays: 3, tags: ["latin", "throwback"], camelot: "8A", analysed: true, missing: [] });
  });

  it("shows the file's tag BPM and key, marked as from the tag, with the app's own where it differs", () => {
    const tagged = toMusicRow(song({ bpm: null, key: null, camelotKey: null, tagBpm: 128, tagKey: "A minor", tagCamelotKey: "8A" }));
    expect(tagged).toMatchObject({ analysed: false, bpm: 128, bpmFromTag: true, measuredBpm: null, key: "A minor", camelot: "8A", keyFromTag: true, measuredKey: null });
    const both = toMusicRow(song({ bpm: 98.4, key: "C major", camelotKey: "8B", tagBpm: 128, tagKey: "A minor", tagCamelotKey: "8A" }));
    expect(both).toMatchObject({ analysed: true, bpm: 128, bpmFromTag: true, measuredBpm: 98.4, key: "A minor", camelot: "8A", keyFromTag: true, measuredKey: "C major" });
    expect(toMusicRow(song({ bpm: null, key: null, camelotKey: null })).bpm).toBeNull();
  });

  it("shows a hand-set value as the app's own, not as a tag", () => {
    const row = toMusicRow(song({ bpm: 98.4, key: "C major", camelotKey: "8B", tagBpm: 128, tagKey: "A minor", tagCamelotKey: "8A", bpmSource: "manual" }));
    expect(row).toMatchObject({ bpm: 98.4, bpmFromTag: false, measuredBpm: null, key: "C major", camelot: "8B", keyFromTag: false, measuredKey: null });
  });

  it("says when a listed tag is one the player does not use", () => {
    const title = "Song (Transition 120-104)";
    expect(toMusicRow(song({ title, bpm: null, tagBpm: 104 }))).toMatchObject({ bpm: 104, bpmFromTag: true, bpmTagUnused: true });
    expect(toMusicRow(song({ title, bpm: 120, tagBpm: 104 }))).toMatchObject({ bpm: 120, bpmFromTag: false, bpmTagUnused: false });
    expect(toMusicRow(song({ bpm: null, tagBpm: 104 }))).toMatchObject({ bpm: 104, bpmTagUnused: false });
  });

  it("does not call the stand-in of a failed analysis the app's measurement", () => {
    expect(toMusicRow(song({ bpm: 120, bpmConfidence: 0, tagBpm: 95 }))).toMatchObject({ bpm: 95, bpmFromTag: true, measuredBpm: null });
    expect(toMusicRow(song({ bpm: 120, bpmConfidence: 0.2, tagBpm: 95 }))).toMatchObject({ bpm: 95, measuredBpm: 120 });
  });

  it("keeps a file tag in the row when something else is shown, so a search that found it can be seen", () => {
    const tags = { tagBpm: 128, tagKey: "G# minor", tagCamelotKey: "1A" };
    const hand = toMusicRow(song({ ...tags, bpm: 100, bpmSource: "manual" }));
    expect(hand).toMatchObject({ bpm: 100, otherTagBpm: 128, key: "A minor", otherTagKey: "G# minor", otherTagCamelot: "1A" });
    const close = toMusicRow(song({ ...tags, bpm: 127.2 }));
    expect(close).toMatchObject({ bpm: 127.2, otherTagBpm: 128, otherTagKey: null, measuredKey: "A minor", measuredCamelot: "8A" });
    const cleared = toMusicRow(song({ ...tags, key: null, camelotKey: null, bpmSource: "manual-key" }));
    expect(cleared).toMatchObject({ key: null, otherTagKey: "G# minor", otherTagCamelot: "1A", measuredKey: null, measuredCamelot: null });
  });

  it("says nothing twice about a tag that is shown, or that the file does not have", () => {
    expect(toMusicRow(song({ tagBpm: 128, tagKey: "G# minor", tagCamelotKey: "1A" }))).toMatchObject({ otherTagBpm: null, otherTagKey: null, otherTagCamelot: null });
    expect(toMusicRow(song({ bpmSource: "manual" }))).toMatchObject({ otherTagBpm: null, otherTagKey: null, otherTagCamelot: null });
    expect(toMusicRow(song({ bpm: 120, bpmConfidence: 0, tagBpm: 120 }))).toMatchObject({ bpm: 120, bpmFromTag: true, otherTagBpm: null });
  });

  it("calls a song analysed only when it has a tempo", () => {
    expect(toMusicRow(song({ bpm: null })).analysed).toBe(false);
  });

  it("marks a song with no classification and no artist as missing both, and survives bad JSON", () => {
    const row = toMusicRow(song({ artist: "", genreInfo: null, tagsJson: "{oops" }));
    expect(row.missing).toEqual(["artist", "genre"]);
    expect(row.genre).toBeNull();
    expect(row.tags).toEqual([]);
  });
});

describe("parseKeyInput", () => {
  it("reads names, short forms and flats", () => {
    expect(parseKeyInput("A minor")).toEqual({ key: "A minor", camelotKey: "8A" });
    expect(parseKeyInput("Am")).toEqual({ key: "A minor", camelotKey: "8A" });
    expect(parseKeyInput("C")).toEqual({ key: "C major", camelotKey: "8B" });
    expect(parseKeyInput("F# major")).toEqual({ key: "F# major", camelotKey: "2B" });
    expect(parseKeyInput("Db min")).toEqual({ key: "C# minor", camelotKey: "12A" });
    expect(parseKeyInput("Bb")).toEqual({ key: "A# major", camelotKey: "6B" });
    expect(parseKeyInput("Bbm")).toEqual({ key: "A# minor", camelotKey: "3A" });
    expect(parseKeyInput("bm")).toEqual({ key: "B minor", camelotKey: "10A" });
  });

  it("reads a Camelot code back to the key", () => {
    expect(parseKeyInput("8a")).toEqual({ key: "A minor", camelotKey: "8A" });
    expect(parseKeyInput("12B")).toEqual({ key: "E major", camelotKey: "12B" });
  });

  it("rejects what is not a key", () => {
    for (const bad of ["", "H minor", "13A", "0B", "A sharp", "minor", "A minorr"]) expect(parseKeyInput(bad), bad).toBeNull();
  });
});

describe("parseMusicEdit", () => {
  it("accepts a change to each field and tidies it", () => {
    const r = parseMusicEdit({ artist: "  Selena  ", title: "Bidi", bpm: 98.456, key: "Am", tags: ["Latin", "latin", " Throwback "] });
    expect(r).toEqual({
      ok: true,
      data: { artist: "Selena", title: "Bidi", bpm: 98.46, key: "A minor", camelotKey: "8A", tagsJson: '["Latin","Throwback"]' },
    });
  });

  it("clears the key and the tags with null / empty, but never the BPM", () => {
    expect(parseMusicEdit({ key: "", tags: [] })).toEqual({ ok: true, data: { key: null, camelotKey: null, tagsJson: null } });
    expect(parseMusicEdit({ bpm: null })).toMatchObject({ ok: false });
  });

  it("stores a typed tempo or key as set by hand, trusted as one, and leaves other edits alone", () => {
    expect(musicEditColumns({ bpm: 120 }, null)).toEqual({ bpm: 120, bpmConfidence: HAND_SET_CONFIDENCE, bpmSource: "manual-tempo" });
    expect(musicEditColumns({ key: "A minor", camelotKey: "8A" }, "manual-tempo")).toEqual({ key: "A minor", camelotKey: "8A", keyConfidence: HAND_SET_CONFIDENCE, bpmSource: "manual" });
    expect(musicEditColumns({ key: null, camelotKey: null }, null)).toEqual({ key: null, camelotKey: null, keyConfidence: 0, bpmSource: "manual-key" });
    expect(musicEditColumns({ artist: "A", tagsJson: null }, "tap")).toEqual({ artist: "A", tagsJson: null });
    // Stored as a sure key, so whatever reads the saved analysis takes it.
    expect(trustedCamelot("8A", musicEditColumns({ key: "A minor", camelotKey: "8A" }, null).keyConfidence)).toBe("8A");
  });

  it("refuses a blank artist or name, a bad BPM, a bad key and a non-list of tags", () => {
    expect(parseMusicEdit({ artist: "   " })).toMatchObject({ ok: false });
    expect(parseMusicEdit({ title: 5 })).toMatchObject({ ok: false });
    for (const bpm of [10, 500, "128", NaN]) expect(parseMusicEdit({ bpm }), String(bpm)).toMatchObject({ ok: false });
    expect(parseMusicEdit({ key: "nonsense" })).toMatchObject({ ok: false });
    expect(parseMusicEdit({ tags: "a,b" })).toMatchObject({ ok: false });
  });

  it("refuses an empty or non-object body, and ignores fields it does not know", () => {
    expect(parseMusicEdit(null)).toMatchObject({ ok: false });
    expect(parseMusicEdit({})).toMatchObject({ ok: false, error: "Nothing to change." });
    expect(parseMusicEdit({ userId: "someone-else", storageKey: "x", artist: "A" })).toEqual({ ok: true, data: { artist: "A" } });
  });
});

describe("splitTagInput", () => {
  it("splits on commas and new lines and drops empties", () => {
    expect(splitTagInput("halloween, spooky,, \n horror ")).toEqual(["halloween", "spooky", "horror"]);
    expect(splitTagInput("")).toEqual([]);
  });
});
