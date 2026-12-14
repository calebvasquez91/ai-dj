import { describe, expect, it } from "vitest";
import { buildVibeIndex, isPartOnly, songKeyOf, versionRank } from "@/lib/curate/vibe";
import { runCuration, type CurateDeps } from "@/lib/curate/run";
import { isHolidayTrack } from "@/lib/curate/eligibility";
import type { PlaylistSignal } from "@/lib/curate/mentions";
import type { GenreTag, Track } from "@/types/music";

const tag = (genre: string): GenreTag => ({ genre, source: "musicbrainz", confidence: 0.9, updatedAt: 1 });
const song = (id: string, artist: string, title: string, genre: string, bpm: number, year = 2023): Track & { testBpm: number } =>
  ({ id, title, artist, durationSec: 200, addedAt: 0, source: "local", genreTags: [tag(genre)], year, testBpm: bpm }) as Track & { testBpm: number };

const sabrina = [
  song("espresso-dirty", "Sabrina Carpenter", "Espresso (Quick Hit Dirty)", "Pop", 104),
  song("espresso-clean", "Sabrina Carpenter", "Espresso (Quick Hit Clean)", "Pop", 104),
  song("espresso-remix", "Sabrina Carpenter", "Espresso (Some DJ Remix) (Clean)", "Pop", 118),
  song("thumbs-inst", "Sabrina Carpenter", "Thumbs (Instrumental)", "Pop", 101),
  song("feather", "Sabrina Carpenter", "Feather (Quick Hit Clean)", "Pop", 124),
  song("please", "Sabrina Carpenter & Dolly Parton", "Please Please Please (Clean)", "Pop", 107),
  song("juno", "Sabrina Carpenter", "Juno (Clean)", "Pop", 131),
  song("xmas", "Sabrina Carpenter", "A Nonsense Christmas (Clean)", "Pop", 110),
];
const friends = Array.from({ length: 20 }, (_, i) => song(`pop${i}`, `Singer ${i % 10}`, `Pop Tune ${i}`, "Pop", 110 + (i % 5)));
const strangers = Array.from({ length: 20 }, (_, i) => song(`metal${i}`, `Band ${i}`, `Riff ${i}`, "Metal", 180, 1988));
const library: Track[] = [...sabrina, ...friends, ...strangers];
const playlists: PlaylistSignal[] = [{ name: "Summer Girls", trackIds: ["espresso-clean", "feather", "pop15", "pop16", "pop17"] }];

const deps: CurateDeps = {
  parseWithLlm: async () => null,
  loadLibrary: async () => ({ tracks: library, bpmOf: (t) => (t as unknown as { testBpm: number }).testBpm }),
  loudnessOf: async () => new Map(),
  refine: async () => null,
  discover: async () => [],
  loadPlaylists: async () => playlists,
};
const curate = async (request: string, over: Partial<CurateDeps> = {}) => {
  const r = await runCuration({ request }, { ...deps, ...over });
  if (r.kind !== "preview") throw new Error(`expected a preview, got ${r.kind}`);
  return r.preview;
};
const ids = (p: { tracks: { id: string }[] }) => p.tracks.map((t) => t.id);

describe("songs and their versions", () => {
  it("gives every edit of a song one key, mashups under the first song", () => {
    const keys = new Set(sabrina.slice(0, 3).map(songKeyOf));
    expect(keys.size).toBe(1);
    expect(songKeyOf({ artist: "Sabrina Carpenter vs Snoop Dogg", title: "Bed Chem vs Who Am I (Blend)" })).toBe(songKeyOf({ artist: "Sabrina Carpenter", title: "Bed Chem (Clean)" }));
    expect(songKeyOf({ artist: "Unknown Artist", title: "Rema - Calm Down" })).not.toBe(songKeyOf({ artist: "Unknown Artist", title: "Rema - Soundgasm" }));
  });

  it("never picks a vocal-only or backing-only file, and prefers the version a playlist already uses", () => {
    expect(isPartOnly("Thumbs (Instrumental)")).toBe(true);
    expect(isPartOnly("Thumbs (Clean) (Acapella)")).toBe(true);
    expect(isPartOnly("Juno (Acapella Starter) (Clean)")).toBe(false);
    expect(versionRank({ title: "Espresso (Remix)" }, 1)).toBeGreaterThan(versionRank({ title: "Espresso (Clean)" }, 0));
  });

  it("learns what sits together, counting a huge list for little", () => {
    const dump: PlaylistSignal = { name: "Everything", trackIds: library.map((t) => t.id) };
    const vibe = buildVibeIndex(library, [...playlists, dump]);
    const beside = vibe.neighbors(new Set([songKeyOf(sabrina[0])]));
    expect(beside(songKeyOf(friends[15]))).toBeGreaterThan(beside(songKeyOf(friends[1])));
    expect(vibe.curated(songKeyOf(friends[15]))).toBeGreaterThan(vibe.curated(songKeyOf(friends[1])));
  });
});

describe("a playlist built around an artist", () => {
  it("mixes the artist's songs, once each, with songs of a similar sound, favouring the ones a DJ put beside them", async () => {
    const p = await curate("create a playlist with Sabrina Carpenter");
    const own = ids(p).filter((id) => sabrina.some((t) => t.id === id));
    const others = ids(p).filter((id) => !own.includes(id));
    expect(own.length).toBeGreaterThanOrEqual(3);
    expect(others.length).toBeGreaterThanOrEqual(5);
    expect(others.every((id) => id.startsWith("pop"))).toBe(true);
    expect(others).toEqual(expect.arrayContaining(["pop15", "pop16", "pop17"]));
    expect(own.filter((id) => id.startsWith("espresso"))).toHaveLength(1);
    expect(own).not.toContain("thumbs-inst");
    expect(own).not.toContain("xmas");
    expect(p.title).toBe("Sabrina Carpenter Mix");
    expect(p.description).toContain("by Sabrina Carpenter");
    expect(p.spec.artists).toEqual(["Sabrina Carpenter"]);
  });

  it("keeps to the artist when only they are asked for", async () => {
    const p = await curate("only Sabrina Carpenter");
    expect(ids(p).every((id) => sabrina.some((t) => t.id === id))).toBe(true);
    expect(p.shortfall).not.toBeNull();
  });

  it("uses a title's Clean or Dirty label under clean-only", async () => {
    const p = await curate("Sabrina Carpenter, clean only", { loadPlaylists: async () => [] });
    expect(ids(p)).not.toContain("espresso-dirty");
  });

  it("includes holiday songs when holiday music is asked for", async () => {
    const p = await curate("christmas with Sabrina Carpenter", { loadLibrary: async () => ({ tracks: [...sabrina, ...friends].map((t) => (t.id === "xmas" ? { ...t, genreTags: [{ ...tag("Holiday"), subgenre: "Christmas" }] } : t)), bpmOf: () => null }) });
    expect(ids(p)).toContain("xmas");
  });

  it("still works when the playlists cannot be read", async () => {
    const p = await curate("Sabrina Carpenter", {
      loadPlaylists: async () => {
        throw new Error("down");
      },
    });
    expect(ids(p).length).toBeGreaterThan(5);
  });
});

describe("holiday songs and two artists", () => {
  it("leaves out a song only a Christmas playlist gives away", async () => {
    const p = await curate("Sabrina Carpenter", { loadPlaylists: async () => [{ name: "Gangsta Xmas", trackIds: ["juno", "pop0"] }] });
    expect(ids(p)).not.toContain("juno");
    expect(ids(p)).not.toContain("pop0");
  });

  it("keeps the artist's songs when another genre is asked for alongside", async () => {
    const p = await curate("Sabrina Carpenter and some metal");
    const artists = p.tracks.map((t) => t.artist);
    expect(artists.some((a) => a.startsWith("Sabrina"))).toBe(true);
    expect(artists.some((a) => a.startsWith("Band"))).toBe(true);
  });

  it("does not take a Spanish 'Santa' for Christmas", () => {
    expect(isHolidayTrack({ title: "Mi Santa" })).toBe(false);
    expect(isHolidayTrack({ title: "Santa Tell Me (Clean)" })).toBe(true);
  });

  it("gives each named artist a place", async () => {
    const p = await curate("Sabrina Carpenter and Singer 3");
    const artists = p.tracks.map((t) => t.artist);
    expect(artists.filter((a) => a === "Singer 3").length).toBeGreaterThanOrEqual(2);
    expect(artists.filter((a) => a.startsWith("Sabrina")).length).toBeGreaterThanOrEqual(2);
  });
});

describe("a playlist modelled on a playlist", () => {
  it("takes some of its songs and others with the same sound", async () => {
    const p = await curate("something like Summer Girls");
    expect(p.spec.like).toBe("Summer Girls");
    expect(ids(p)).toEqual(expect.arrayContaining(["pop15", "pop16", "pop17"]));
    expect(ids(p).some((id) => id.startsWith("metal"))).toBe(false);
    expect(p.title).toBe("Like Summer Girls");
  });
});
