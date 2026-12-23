import { describe, expect, it, vi } from "vitest";
import { Jimp } from "jimp";
import { gatherEvidence, type GatherDeps } from "./gather";
import { ApplyInterrupted, applyProposals, createMemoryLibrary, revertChanges, snapshotOf, type CoverMaker, type LibraryRecord } from "./library";
import { buildProposals, type MatchFacts } from "./proposal";
import { isTagWord, isMoodWord } from "./tags";
import { emptyMeta, record } from "./testKit";
import type { FieldProposal, RawTag } from "./types";
import type { ReleaseFact } from "./years";
import type { ProviderInput } from "@/lib/genre/types";

const album = (year: number, title = "Album"): ReleaseFact => ({ year, primaryType: "Album", secondaryTypes: [], status: "Official", title, disambiguation: "" });
const input = (r: LibraryRecord): ProviderInput => ({ trackId: r.id, title: r.title, artist: r.artist, durationSec: r.durationSec, source: "local", storageKey: "k", mimeType: "audio/mpeg" });

async function png(): Promise<Buffer> {
  return Buffer.from(await new Jimp({ width: 700, height: 700, color: 0x3366ffff }).getBuffer("image/png"));
}

const mbMatch = (over: Partial<MatchFacts> = {}): MatchFacts => ({
  source: "musicbrainz", confidence: 0.96, title: "Song", artist: "Artist", artistCredit: "Artist feat. Guest", album: "The Album", albumArtist: "Artist", trackNumber: 3,
  recordingFirstYear: 1986, releases: [album(1986)], releaseMbid: "rel-1", releaseGroupMbid: "rg-1", recordingMbid: "rec-1", ...over,
});

interface Fakes {
  file?: Awaited<ReturnType<NonNullable<GatherDeps["readFile"]>>>;
  match?: MatchFacts | null;
  lastfm?: RawTag[];
  caa?: Uint8Array | null;
  llm?: { moods: string[]; subgenres: string[]; unknown?: boolean } | null;
}
function deps(f: Fakes = {}): GatherDeps {
  return {
    readFile: async () => f.file ?? null,
    fingerprint: null,
    mb: {
      searchBest: vi.fn(async () => (f.match ? { recording: { id: "rec-1", tags: [{ name: "trap", count: 3 }] }, confidence: f.match.confidence } : null)),
      lookupRecording: vi.fn(async () => ({ id: "rec-1", tags: [{ name: "trap", count: 3 }] })),
      factsFor: vi.fn(async () => f.match!),
    } as unknown as GatherDeps["mb"],
    discogs: null,
    lastfm: { configured: () => true, tags: async () => f.lastfm ?? [] } as unknown as GatherDeps["lastfm"],
    cover: { front: async () => (f.caa ? { bytes: f.caa, from: "release" as const } : null) } as unknown as GatherDeps["cover"],
    llm: f.llm === undefined ? null : ({ configured: () => true, choose: async () => (f.llm ? { ...f.llm, source: "llm" as const } : null) } as unknown as GatherDeps["llm"]),
  };
}

const lastfm: RawTag[] = [
  { name: "trap", weight: 100, source: "lastfm-track" }, { name: "chill", weight: 80, source: "lastfm-track" }, { name: "sad", weight: 60, source: "lastfm-track" },
  { name: "dark", weight: 50, source: "lastfm-artist" }, { name: "seen live", weight: 90, source: "lastfm-track" }, { name: "1986", weight: 70, source: "lastfm-track" },
];

const makeCover: CoverMaker = async (p) => ({ source: p.source, hash: "abc123", url600: "k-600", url120: "k-120", releaseMbid: p.releaseMbid ?? null });
const approveAll = (ps: FieldProposal[]) => ps.map((p) => ({ ...p, decision: "approved" as const }));

async function enrich(rec: LibraryRecord, f: Fakes) {
  const snap = snapshotOf(rec);
  const g = await gatherEvidence(snap, input(rec), deps(f));
  return { ...buildProposals(snap, g.evidence), sources: g.sources };
}

describe("a full run on one song", () => {
  it("fills the gaps, and the genre is byte-for-byte unchanged", async () => {
    const rec = record({ artist: "Unknown Artist", genre: "Hip-Hop", genreStatus: "confirmed" });
    const lib = createMemoryLibrary([rec]);
    const before = JSON.stringify([lib.records.get("t1")!.genre, lib.records.get("t1")!.genreStatus]);
    const r = await enrich(rec, { match: mbMatch(), lastfm, llm: { moods: ["chill", "sad", "dark"], subgenres: ["trap"] }, caa: await png() });
    expect(r.proposals.map((p) => p.field).sort()).toEqual(["album", "albumArtist", "artist", "artistCredit", "cover", "tags", "trackNumber", "year"].sort());
    const out = await applyProposals({ lib, makeCover }, [{ trackId: "t1", proposals: approveAll(r.proposals) }]);
    expect(out.changes.length).toBe(r.proposals.length);
    const after = lib.records.get("t1")!;
    expect(JSON.stringify([after.genre, after.genreStatus])).toBe(before);
    expect(after.artist).toBe("Artist");
    expect(after.meta?.originalYear).toBe(1986);
    expect(after.cover?.source).toBe("coverartarchive");
    // genre was never a candidate for a write
    expect(out.changes.some((c) => (c.field as string) === "genre")).toBe(false);
  });

  it("writes only single lowercase words from the vocabulary, de-duplicated, preserving what was there", async () => {
    const rec = record({ tags: ["MyOwn Tag", "chill"] });
    const lib = createMemoryLibrary([rec]);
    const r = await enrich(rec, { match: mbMatch(), lastfm, llm: { moods: ["chill", "Sad", "dark", "not a mood", "hype"], subgenres: ["trap", "seen live", "made up"] } });
    await applyProposals({ lib, makeCover }, [{ trackId: "t1", proposals: approveAll(r.proposals) }]);
    const tags = lib.records.get("t1")!.tags;
    expect(tags.slice(0, 2)).toEqual(["MyOwn Tag", "chill"]);
    const added = tags.slice(2);
    expect(added.length).toBeGreaterThan(0);
    for (const t of added) expect(isTagWord(t)).toBe(true);
    expect(new Set(tags.map((t) => t.toLowerCase())).size).toBe(tags.length);
    expect(tags.length).toBeLessThanOrEqual(12);
    expect(added.filter(isMoodWord).every((m) => ["chill", "sad", "dark", "hype"].includes(m))).toBe(true);
  });

  it("does not call a slow quiet song hype, even if the model does", async () => {
    const rec = record({ bpm: 70, energy: 0.2 });
    const r = await enrich(rec, { match: mbMatch(), lastfm, llm: { moods: ["hype", "energetic", "sad", "melodic", "dark"], subgenres: ["trap"] } });
    const tags = r.proposals.find((p) => p.field === "tags")!.proposed as string[];
    expect(tags).not.toContain("hype");
    expect(tags).not.toContain("energetic");
    expect(tags).toContain("sad");
  });

  it("works with no model: the local picker chooses and the source says so", async () => {
    const r = await enrich(record(), { match: mbMatch(), lastfm });
    const p = r.proposals.find((p) => p.field === "tags");
    expect(p?.source).toBe("lastfm");
    expect(r.sources.find((s) => s.source === "llm")).toMatchObject({ ran: false });
  });

  it("stores a 1986 song remastered in 2014 as both years, in their kinds", async () => {
    const rec = record({ title: "Song (Remastered 2014)" });
    const lib = createMemoryLibrary([rec]);
    const r = await enrich(rec, { match: mbMatch({ releases: [album(1986), album(2014)] }), file: { facts: { year: 2014 }, picture: null } });
    await applyProposals({ lib, makeCover }, [{ trackId: "t1", proposals: approveAll(r.proposals) }]);
    const meta = lib.records.get("t1")!.meta!;
    expect(meta.originalYear).toBe(1986);
    expect(meta.extraYears).toEqual([{ year: 2014, kind: "remaster" }]);
  });

  it("stores a 1999 remix of a 1995 song as 1995 original and 1999 remix", async () => {
    const rec = record({ title: "Song (Club Mix)" });
    const lib = createMemoryLibrary([rec]);
    const r = await enrich(rec, { match: mbMatch({ recordingFirstYear: 1999, remixOfYear: 1995, releases: [album(1999, "Remixes")] }) });
    await applyProposals({ lib, makeCover }, [{ trackId: "t1", proposals: approveAll(r.proposals) }]);
    const meta = lib.records.get("t1")!.meta!;
    expect([meta.originalYear, meta.extraYears]).toEqual([1995, [{ year: 1999, kind: "remix" }]]);
  });
});

describe("existing values are never overwritten", () => {
  it("skips a field filled since the dry run, and a manual one", async () => {
    const rec = record({ artist: "Unknown Artist" });
    const lib = createMemoryLibrary([rec]);
    const r = await enrich(rec, { match: mbMatch() });
    // After the dry run a person fills the artist and the album, and locks the albumArtist.
    const cur = lib.records.get("t1")!;
    cur.artist = "Typed By Hand";
    cur.meta = { ...emptyMeta(), album: "Typed Album", fieldSources: { albumArtist: "manual" } };
    const out = await applyProposals({ lib, makeCover }, [{ trackId: "t1", proposals: approveAll(r.proposals) }]);
    const after = lib.records.get("t1")!;
    expect(after.artist).toBe("Typed By Hand");
    expect(after.meta?.album).toBe("Typed Album");
    expect(after.meta?.albumArtist).toBeNull();
    expect(out.skipped.map((s) => s.field)).toEqual(expect.arrayContaining(["artist", "album", "albumArtist"]));
  });

  it("applies only the proposals that were approved", async () => {
    const rec = record();
    const lib = createMemoryLibrary([rec]);
    const r = await enrich(rec, { match: mbMatch() });
    const some = r.proposals.map((p, i) => ({ ...p, decision: i === 0 ? ("approved" as const) : ("skipped" as const) }));
    const out = await applyProposals({ lib, makeCover }, [{ trackId: "t1", proposals: some }]);
    expect(out.changes).toHaveLength(1);
  });

  it("leaves an unmatched song as it is and invents nothing", async () => {
    const rec = record({ title: "Bootleg Edit" });
    const lib = createMemoryLibrary([rec]);
    const r = await enrich(rec, { match: null, lastfm: [] });
    expect(r.unmatched).toBe(true);
    await applyProposals({ lib, makeCover }, [{ trackId: "t1", proposals: approveAll(r.proposals) }]);
    expect(lib.writes).toBe(0);
    expect(lib.records.get("t1")).toEqual(rec);
  });
});

describe("dry run and revert", () => {
  it("a dry run (gathering and proposing) writes nothing to the library", async () => {
    const rec = record();
    const lib = createMemoryLibrary([rec]);
    const d = deps({ match: mbMatch(), lastfm, caa: await png() });
    const g = await gatherEvidence(snapshotOf((await lib.load("t1"))!), input(rec), d);
    buildProposals(snapshotOf(rec), g.evidence);
    expect(lib.writes).toBe(0);
    expect(lib.records.get("t1")).toEqual(rec);
  });

  it("Revert this run restores the previous values, and leaves a field a person changed afterwards", async () => {
    const rec = record({ artist: "Unknown Artist", tags: ["MyTag"] });
    const lib = createMemoryLibrary([rec]);
    const r = await enrich(rec, { match: mbMatch(), lastfm, llm: { moods: ["chill", "sad", "dark"], subgenres: ["trap"] }, caa: await png() });
    const { changes } = await applyProposals({ lib, makeCover }, [{ trackId: "t1", proposals: approveAll(r.proposals) }]);
    expect(lib.records.get("t1")).not.toEqual(rec);
    // A person edits the album after the run.
    lib.records.get("t1")!.meta!.album = "Edited Later";
    const out = await revertChanges(lib, changes);
    const after = lib.records.get("t1")!;
    expect(after.artist).toBe("Unknown Artist");
    expect(after.tags).toEqual(["MyTag"]);
    expect(after.cover).toBeNull();
    expect(after.meta?.originalYear).toBeNull();
    expect(after.meta?.album).toBe("Edited Later");
    expect(out.skipped.map((s) => s.field)).toEqual(["album"]);
    expect(after.genre).toBe(rec.genre);
  });
});

describe("a write that fails part-way", () => {
  it("logs every change before it is written, takes back the log row of the one that failed, and reports what was written", async () => {
    const rec = record({ artist: "Unknown Artist", tags: ["MyTag"] });
    const memory = createMemoryLibrary([rec]);
    const r = await enrich(rec, { match: mbMatch(), lastfm, llm: { moods: ["chill", "sad", "dark"], subgenres: ["trap"] }, caa: await png() });
    // The third write fails, as a database error would.
    let writes = 0;
    const lib = { ...memory, load: memory.load, apply: async (id: string, patch: Parameters<typeof memory.apply>[1]) => { if (++writes === 3) throw new Error("database timeout"); await memory.apply(id, patch); } };
    const log: { field: string; id: number }[] = [];
    let nextId = 0;
    const record_ = async (c: { field: string }) => {
      const entry = { field: c.field, id: ++nextId };
      log.push(entry);
      return async () => {
        log.splice(log.indexOf(entry), 1);
      };
    };
    const err = await applyProposals({ lib, makeCover, record: record_ }, [{ trackId: "t1", proposals: approveAll(r.proposals) }]).catch((e) => e);
    expect(err).toBeInstanceOf(ApplyInterrupted);
    const done = (err as ApplyInterrupted).outcome.changes;
    expect(done).toHaveLength(2);
    // Every written change has a log row, and nothing is logged that was not written.
    expect(log.map((l) => l.field)).toEqual(done.map((c) => c.field));
    expect(memory.writes).toBe(2);
    // And what was written can be reverted from those rows.
    await revertChanges(memory, done);
    const after = memory.records.get("t1")!;
    expect(after.artist).toBe("Unknown Artist");
    expect(after.tags).toEqual(["MyTag"]);
    expect(after.meta?.album ?? null).toBeNull();
    expect(after.genre).toBe(rec.genre);
  });
});

describe("evidence from the sources", () => {
  it("logs each source's hit or miss, for the per-source hit rates", async () => {
    const r = await enrich(record(), { match: mbMatch(), lastfm });
    const by = Object.fromEntries(r.sources.map((s) => [s.source, s]));
    expect(by["musicbrainz"]).toMatchObject({ ran: true, hit: true });
    expect(by["lastfm"]).toMatchObject({ ran: true, hit: true });
    expect(by["file-tags"]).toMatchObject({ ran: true, hit: false });
  });

  it("uses an embedded picture first and the archive only when the file has none", async () => {
    const withPic = await enrich(record(), { file: { facts: {}, picture: await png() }, match: mbMatch(), caa: await png() });
    expect(withPic.proposals.find((p) => p.field === "cover")).toMatchObject({ source: "file-tags", proposed: { source: "embedded" } });
    const without = await enrich(record(), { match: mbMatch(), caa: await png() });
    expect(without.proposals.find((p) => p.field === "cover")).toMatchObject({ source: "cover-art-archive", proposed: { source: "coverartarchive" } });
    const none = await enrich(record(), { match: mbMatch(), caa: null });
    expect(none.proposals.find((p) => p.field === "cover")).toBeUndefined();
  });

  it("a song with embedded art gets its cover proposal, one with none keeps the fallback (no cover row)", async () => {
    const none = await enrich(record(), { match: null });
    expect(none.proposals.some((p) => p.field === "cover")).toBe(false);
  });
});
