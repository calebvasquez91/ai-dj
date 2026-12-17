import { describe, expect, it } from "vitest";
import { artistEntries, findArtist, parseResultsTab, pickTopResult, resultsHref, songsLedByArtist, splitArtists } from "./searchResults";
import { searchArtists } from "./search";
import type { Playlist, Track } from "@/types/music";

function track(id: string, title: string, artist: string): Track {
  return { id, title, artist, durationSec: 200, source: "local", sourceUrl: `/t/${id}`, addedAt: 0 } as unknown as Track;
}
function playlist(name: string): Playlist {
  return { id: `p-${name}`, name, tracks: [], createdAt: 0 };
}

describe("splitArtists: the artists named in a credit", () => {
  it("gives one artist for a plain name", () => {
    expect(splitArtists("Bad Bunny")).toEqual(["Bad Bunny"]);
    expect(splitArtists("  Drake  ")).toEqual(["Drake"]);
  });

  it("splits at ft, feat, featuring, with, vs, x, & , and commas", () => {
    expect(splitArtists("Bad Bunny ft Drake")).toEqual(["Bad Bunny", "Drake"]);
    expect(splitArtists("Bad Bunny feat. Drake")).toEqual(["Bad Bunny", "Drake"]);
    expect(splitArtists("Kendrick Lamar ft Ink, Roddy Ricch & Sam Dew")).toEqual(["Kendrick Lamar", "Ink", "Roddy Ricch", "Sam Dew"]);
    expect(splitArtists("Bad Bunny & Young Miko vs Trey Songz")).toEqual(["Bad Bunny", "Young Miko", "Trey Songz"]);
    expect(splitArtists("Kehlani x Jhene Aiko")).toEqual(["Kehlani", "Jhene Aiko"]);
    expect(splitArtists("Carla and Marcus")).toEqual(["Carla", "Marcus"]);
  });

  it("splits the Spanish \"y\" between words, and an Artist - Title credit keeps only the artist", () => {
    expect(splitArtists("Bad Bunny Y Jhay Cortez")).toEqual(["Bad Bunny", "Jhay Cortez"]);
    expect(splitArtists("Bad Bunny - Ni Bien Ni Mal (BPM Supreme Transition Bootleg 64)")).toEqual(["Bad Bunny"]);
    expect(splitArtists("Jay-Z")).toEqual(["Jay-Z"]); // a dash inside a name is not a separator
  });

  it("does not split a word that only contains a separator", () => {
    expect(splitArtists("Maxwell")).toEqual(["Maxwell"]);
    expect(splitArtists("The xx")).toEqual(["The xx"]);
    expect(splitArtists("Fatman Scoop")).toEqual(["Fatman Scoop"]);
  });

  it("keeps the names that are one artist whole", () => {
    expect(splitArtists("Tyler, The Creator")).toEqual(["Tyler, The Creator"]);
    expect(splitArtists("Earth, Wind & Fire")).toEqual(["Earth, Wind & Fire"]);
    expect(splitArtists("Drake ft Tyler, The Creator & Kali Uchis")).toEqual(["Drake", "Tyler, The Creator", "Kali Uchis"]);
  });

  it("keeps duos whole, and only as whole words", () => {
    expect(splitArtists("Wisin & Yandel")).toEqual(["Wisin & Yandel"]);
    expect(splitArtists("Zion y Lennox")).toEqual(["Zion y Lennox"]);
    expect(splitArtists("Chase & Status ft Kano")).toEqual(["Chase & Status", "Kano"]);
    expect(splitArtists("Bad Bunny & Wisin & Yandel")).toEqual(["Bad Bunny", "Wisin & Yandel"]);
    expect(splitArtists("Michase & Status")).toEqual(["Michase", "Status"]); // inside a longer word it is not the duo
  });

  it("lists each artist once, and none for an empty or unknown credit", () => {
    expect(splitArtists("Drake & drake")).toEqual(["Drake"]);
    expect(splitArtists("")).toEqual([]);
    expect(splitArtists("   ")).toEqual([]);
    expect(splitArtists("Unknown artist")).toEqual([]);
  });
});

describe("artistEntries", () => {
  const library = [
    track("1", "Song A", "Bad Bunny ft Drake"),
    track("2", "Song B", "Bad Bunny"),
    track("3", "Song C", "Drake"),
    track("4", "Song D", "Bad Bunny & Young Miko"),
    track("5", "Song E", "Unknown artist"),
  ];

  it("puts every song under each artist it names, most songs first", () => {
    const entries = artistEntries(library);
    expect(entries.map((e) => [e.name, e.tracks.length])).toEqual([
      ["Bad Bunny", 3],
      ["Drake", 2],
      ["Young Miko", 1],
    ]);
    expect(entries[0].tracks.map((t) => t.id)).toEqual(["1", "2", "4"]);
  });

  it("is found by name, with typos tolerated like the rest of the search", () => {
    const entries = artistEntries(library);
    expect(searchArtists(entries, "bad bunny")[0].item.name).toBe("Bad Bunny");
    expect(searchArtists(entries, "young")[0].item.name).toBe("Young Miko");
    expect(searchArtists(entries, "zzz")).toEqual([]);
  });
});

describe("pickTopResult", () => {
  const bunny = { name: "Bad Bunny", tracks: [track("1", "X", "Bad Bunny")] };
  const songs = [track("9", "Bad Bunny Intro", "Someone")];

  it("features the artist when the query is the artist's name or the start of it", () => {
    expect(pickTopResult("bad bunny", { artists: [bunny], playlists: [], songs })).toEqual({ kind: "artist", artist: bunny });
    expect(pickTopResult("bad bun", { artists: [bunny], playlists: [], songs })?.kind).toBe("artist");
    expect(pickTopResult("bad bunny new album", { artists: [bunny], playlists: [], songs })?.kind).toBe("artist"); // the query starts with the artist's name
  });

  it("features a playlist when the query is its whole name", () => {
    const mix = playlist("Gym Mix");
    expect(pickTopResult("gym mix", { artists: [], playlists: [mix], songs: [] })).toEqual({ kind: "playlist", playlist: mix });
    expect(pickTopResult("gym", { artists: [], playlists: [mix], songs: songs })?.kind).toBe("song");
  });

  it("otherwise features the best song, and falls back to the artist, then nothing", () => {
    expect(pickTopResult("intro", { artists: [bunny], playlists: [], songs })).toEqual({ kind: "song", track: songs[0] });
    expect(pickTopResult("intro", { artists: [bunny], playlists: [], songs: [] })?.kind).toBe("artist");
    expect(pickTopResult("intro", { artists: [], playlists: [], songs: [] })).toBeNull();
    expect(pickTopResult("   ", { artists: [bunny], playlists: [], songs })).toBeNull();
  });
});

describe("songsLedByArtist", () => {
  it("puts the artist's own songs first and keeps each group's order", () => {
    const a1 = track("1", "A", "Drake");
    const o1 = track("2", "B", "Rihanna ft Drake");
    const a2 = track("3", "C", "Drake");
    const o2 = track("4", "D", "Someone");
    const drake = { name: "Drake", tracks: [a1, a2] };
    expect(songsLedByArtist([o1, a1, o2, a2], drake).map((t) => t.id)).toEqual(["1", "3", "2", "4"]);
  });

  it("leaves the list alone when the artist has none of them, and does not change the input", () => {
    const list = [track("1", "A", "X"), track("2", "B", "Y")];
    const copy = [...list];
    expect(songsLedByArtist(list, { name: "Z", tracks: [] })).toEqual(list);
    expect(list).toEqual(copy);
  });
});

describe("the address of a view of the results", () => {
  it("reads the chip from the address, and falls back to All", () => {
    expect(parseResultsTab("songs")).toBe("songs");
    expect(parseResultsTab("artists")).toBe("artists");
    expect(parseResultsTab("playlists")).toBe("playlists");
    expect(parseResultsTab("all")).toBe("all");
    expect(parseResultsTab("nonsense")).toBe("all");
    expect(parseResultsTab(null)).toBe("all");
    expect(parseResultsTab(undefined)).toBe("all");
  });

  it("is the plain search for All, and adds the chip or the artist otherwise", () => {
    expect(resultsHref("bad bunny")).toBe("/search?q=bad+bunny");
    expect(resultsHref("bad bunny", { tab: "all" })).toBe("/search?q=bad+bunny");
    expect(resultsHref("bad bunny", { tab: "songs" })).toBe("/search?q=bad+bunny&tab=songs");
    expect(resultsHref("drake", { artist: "Drake" })).toBe("/search?q=drake&artist=Drake");
    expect(resultsHref("drake", { tab: "songs", artist: "Drake" })).toBe("/search?q=drake&artist=Drake"); // an artist wins over a chip
  });

  it("escapes what would break an address, and reads back the same", () => {
    const href = resultsHref("fat man & scoop", { artist: "Tyler, The Creator" });
    const params = new URL(href, "http://x").searchParams;
    expect(params.get("q")).toBe("fat man & scoop");
    expect(params.get("artist")).toBe("Tyler, The Creator");
  });
});

describe("findArtist", () => {
  const entries = artistEntries([track("1", "A", "Tiësto & Drake"), track("2", "B", "tiesto")]);

  it("finds an artist however the name is spelled, with both spellings' songs together", () => {
    expect(findArtist(entries, "TIESTO")?.tracks.map((t) => t.id)).toEqual(["1", "2"]);
    expect(findArtist(entries, " drake ")?.name).toBe("Drake");
  });

  it("shows the spelling most songs use", () => {
    const [entry] = artistEntries([track("1", "A", "Dr Dre"), track("2", "B", "Dr. Dre"), track("3", "C", "Dr. Dre")]);
    expect(entry.name).toBe("Dr. Dre");
    expect(entry.tracks).toHaveLength(3);
    expect(artistEntries([track("4", "D", "AC DC"), track("5", "E", "AC/DC")])[0].name).toBe("AC/DC");
  });

  it("is null for someone with no songs here", () => {
    expect(findArtist(entries, "Nobody")).toBeNull();
  });
});
