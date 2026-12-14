import { describe, expect, it } from "vitest";
import { findMentions } from "@/lib/curate/mentions";
import { explicitStatusOf, marksSongAsHoliday } from "@/lib/curate/eligibility";
import { isPartOnly, songKeyOf } from "@/lib/curate/vibe";
import { runCuration, type CurateDeps } from "@/lib/curate/run";
import type { PlaylistSignal } from "@/lib/curate/mentions";
import type { GenreTag, Track } from "@/types/music";

const tag = (genre: string): GenreTag => ({ genre, source: "musicbrainz", confidence: 0.9, updatedAt: 1 });
const song = (id: string, artist: string, title: string, genre = "Hip-Hop"): Track => ({ id, title, artist, durationSec: 200, addedAt: 0, source: "local", genreTags: [tag(genre)] }) as Track;
const many = (artist: string, n: number, genre?: string) => Array.from({ length: n }, (_, i) => song(`${artist}-${i}`, artist, `${artist} Tune ${i}`, genre));

const library: Track[] = [...many("Drake", 6), ...many("Future", 6), ...many("SZA", 6), ...many("Other Rapper", 12)];
const lists: PlaylistSignal[] = [
  { name: "80s R&B", trackIds: [] },
  { name: "Reggaeton Party", trackIds: [] },
  { name: "Nashville Party", trackIds: [] },
];
const find = (text: string) => findMentions(text, library, lists);

describe("a playlist name inside an ordinary request", () => {
  it("is a genre, era or occasion unless it is asked for as a playlist", () => {
    expect(find("80s R&B for a wedding")).toMatchObject({ like: null, rest: "80s R&B for a wedding" });
    expect(find("make me a reggaeton party").like).toBeNull();
    expect(find("something like reggaeton party").like).toBe("Reggaeton Party");
    expect(find("80s R&B").like).toBe("80s R&B");
    expect(find("my 80s R&B playlist").like).toBe("80s R&B");
    expect(find("a nashville party").like).toBeNull();
    expect(find("something like Nashville Party").like).toBe("Nashville Party");
  });
});

describe("leaving an artist out", () => {
  it.each(["90s rap without Drake", "no Drake please", "no more Drake", "anything but Drake", "rap except for Drake", "don't play Drake", "no songs by Drake", "instead of Drake", "rap other than Drake"])("%s", (request) => {
    expect(find(request)).toMatchObject({ artists: [], excluded: ["Drake"] });
  });

  it("leaves out every name in the list, and takes the words with them", () => {
    expect(find("rap with no Drake or Future")).toMatchObject({ artists: [], excluded: ["Drake", "Future"], rest: "rap with" });
    expect(find("without Drake, SZA and Future").excluded).toEqual(["Drake", "SZA", "Future"]);
    expect(find("no Drake explicit ok").rest).toBe("explicit ok");
  });

  it("stops at the end of the clause, and at words that ask for more", () => {
    expect(find("no, play Drake")).toMatchObject({ artists: ["Drake"], excluded: [] });
    expect(find("instead play Drake")).toMatchObject({ artists: ["Drake"], excluded: [] });
    expect(find("no Drake, just SZA")).toMatchObject({ artists: ["SZA"], excluded: ["Drake"], artistOnly: true });
    expect(find("nothing but Drake")).toMatchObject({ artists: ["Drake"], excluded: [], artistOnly: true });
    expect(find("no explicit Drake songs")).toMatchObject({ artists: ["Drake"], excluded: [] });
  });
});

describe("only that artist", () => {
  it("is not read from 'not just', or from an 'only' about something else", () => {
    for (const request of ["not just Drake, some other rappers too", "not only Drake", "Drake, only clean versions", "Drake only clean versions"]) {
      expect(find(request).artistOnly, request).toBe(false);
    }
    for (const request of ["only Drake", "Drake only", "Drake only, clean versions", "Drake only for 30 minutes", "Drake and SZA only"]) {
      expect(find(request).artistOnly, request).toBe(true);
    }
  });
});

describe("version labels", () => {
  it("rates a title by its version label, not by a name in brackets", () => {
    expect(explicitStatusOf({ title: "Song (Clean Bandit Remix)" })).toBe("unknown");
    expect(explicitStatusOf({ title: "Song (Clean Bandit Remix) (Dirty)" })).toBe("explicit");
    for (const title of ["Song (Clean)", "Song (Quick Hit Clean)", "Song (Clean Short Edit)", "Song (Intro Clean)", "Song (Clean Acapella)"]) expect(explicitStatusOf({ title }), title).toBe("clean");
    expect(explicitStatusOf({ title: "Song (Dirty Extended)" })).toBe("explicit");
  });

  it("knows the bare vocal or backing from an edit of the whole song", () => {
    for (const title of ["Song (Acapella)", "Song (Acapella Dirty)", "Song (Clean Acapella)", "Song (Acapella Tool Loop)", "Song [Instrumental]", "Song (Instrumental)"]) expect(isPartOnly(title), title).toBe(true);
    for (const title of ["Song (Instrumental Intro) (Clean)", "Song (BPM Supreme Acapella In)", "Song (DJ Bruce Acapella Break) (Dirty)", "Song (BPM Latino Peracapella Edit)"]) expect(isPartOnly(title), title).toBe(false);
  });

  it("keeps titles in other scripts apart", () => {
    const key = (title: string) => songKeyOf({ artist: "Group", title });
    expect(key("봄날")).not.toBe(key("피 땀 눈물"));
    expect(key("사랑 Love")).not.toBe(key("이별 Love"));
    expect(key("봄날 (Clean)")).toBe(key("봄날 (Dirty)"));
  });

  it("does not call a song a holiday song because somebody made a Christmas edit or mashup of it", () => {
    const marks = (title: string, listed = true, artist = "A") => marksSongAsHoliday({ title, artist }, listed);
    expect(marks("Blinding Lights (Muzik Junkies Christmas Edit) (Clean Short Edit)")).toBe(false);
    expect(marks("Bodak Yellow (BPM Supreme Xmas Remix)")).toBe(false);
    expect(marks("Rockstar vs Wonderful Christmastime")).toBe(false);
    expect(marks("LUNA (DJ Carlo Kou Open Christmas) (Dirty Short Edit)")).toBe(false);
    expect(marks("Blue Christmas (Clean)", false)).toBe(true);
    expect(marks("Wonderful Christmastime (BPM Supreme Remix)", false)).toBe(true);
    expect(marks("Be Thankful (Clean)")).toBe(true);
    expect(marks("Be Thankful (Clean)", false)).toBe(false);
  });
});

const deps = (tracks: Track[], playlists: PlaylistSignal[] = [], parseWithLlm: CurateDeps["parseWithLlm"] = async () => null): CurateDeps => ({
  parseWithLlm,
  loadLibrary: async () => ({ tracks, bpmOf: () => 100 }),
  loudnessOf: async () => new Map(),
  refine: async () => null,
  discover: async () => [],
  loadPlaylists: async () => playlists,
});
const curate = async (request: string, d: CurateDeps) => {
  const r = await runCuration({ request }, d);
  if (r.kind !== "preview") throw new Error(`expected a preview, got ${r.kind}`);
  return r.preview;
};

describe("through the whole request", () => {
  it("leaves the named artist's songs out", async () => {
    const p = await curate("hip hop without Drake", deps(library));
    expect(p.tracks.length).toBeGreaterThan(5);
    expect(p.tracks.some((t) => t.artist === "Drake")).toBe(false);
    expect(p.spec.excludeArtists).toEqual(["Drake"]);
    expect(p.description).toContain("No Drake songs.");
  });

  it("offers the ordinary version of a song whose Christmas edit sits in a holiday playlist", async () => {
    const tracks = [...many("Other Rapper", 4), song("edit", "Weeknd", "Lights (DJ Christmas Edit) (Clean)"), song("plain", "Weeknd", "Lights (Clean)")];
    const p = await curate("hip hop", deps(tracks, [{ name: "XMAS Breaks", trackIds: ["edit", "Other Rapper-0"] }]));
    const ids = p.tracks.map((t) => t.id);
    expect(ids).toContain("plain");
    expect(ids).not.toContain("edit");
    expect(ids).not.toContain("Other Rapper-0");
  });

  it("gives a named playlist a turn beside two named artists", async () => {
    const tracks = [...many("Drake", 20), ...many("SZA", 20), ...many("Friend", 4)];
    const list: PlaylistSignal = { name: "Nashville Party", trackIds: ["Friend-0", "Friend-1", "Friend-2"] };
    const p = await curate("something like Nashville Party with Drake and SZA", deps(tracks, [list]));
    expect(p.tracks.filter((t) => t.artist === "Friend").length).toBeGreaterThan(0);
    expect(p.description).toContain("by Drake and SZA or from Nashville Party");
  });

  it("reads the rest of the request itself when the model finds nothing in it", async () => {
    const p = await curate("a chill playlist with Drake", deps(library, [], async () => ({ genres: [], moods: [], clarification: "What kind of music?" })));
    expect(p.spec.moods).toContain("chill");
    expect(p.spec.artists).toEqual(["Drake"]);
  });
});
