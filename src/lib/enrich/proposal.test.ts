import { describe, expect, it } from "vitest";
import { EMPTY_EVIDENCE, buildProposals, gapsOf, isLocked, needsEnrichment, tagConfidence, type Evidence, type MatchFacts } from "./proposal";
import { emptyMeta, snapshot } from "./testKit";
import { ENRICH_FIELDS } from "./types";
import type { ReleaseFact } from "./years";

const album = (year: number, title = "Album"): ReleaseFact => ({ year, primaryType: "Album", secondaryTypes: [], status: "Official", title, disambiguation: "" });
const mbMatch = (over: Partial<MatchFacts> = {}): MatchFacts => ({
  source: "musicbrainz", confidence: 0.95, title: "Song", artist: "Artist", artistCredit: "Artist feat. Guest", album: "The Album", albumArtist: "Artist", trackNumber: 3,
  recordingFirstYear: 1986, releases: [album(1986)], ...over,
});
const ev = (over: Partial<Evidence> = {}): Evidence => ({ ...EMPTY_EVIDENCE, ...over });
const fields = (r: ReturnType<typeof buildProposals>) => r.proposals.map((p) => p.field).sort();

describe("what the job may write", () => {
  it("has no genre field at all", () => {
    expect((ENRICH_FIELDS as readonly string[]).includes("genre")).toBe(false);
  });
});

describe("gaps and locks", () => {
  it("lists only what is empty", () => {
    const s = snapshot({ title: "Real", artist: "Real", tags: ["chill", "sad", "dark", "trap"], meta: { ...emptyMeta(), album: "A", albumArtist: "B", artistCredit: "C", trackNumber: 1, originalYear: 1990 }, cover: { source: "embedded", hash: "h", url600: "", url120: "", releaseMbid: null } });
    expect(gapsOf(s)).toEqual([]);
    expect(needsEnrichment(s)).toBe(false);
  });

  it("treats a placeholder artist as missing", () => {
    expect(gapsOf(snapshot({ artist: "Unknown Artist" }))).toContain("artist");
  });

  it("locks a field marked manual even when it is empty, years once confirmed, and a cover a person set or removed", () => {
    const s = snapshot({ meta: { ...emptyMeta(), fieldSources: { album: "manual" }, yearStatus: "confirmed" }, cover: { source: "none", hash: "", url600: "", url120: "", releaseMbid: null } });
    expect(isLocked(s, "album")).toBe(true);
    expect(isLocked(s, "year")).toBe(true);
    expect(isLocked(s, "cover")).toBe(true);
    expect(gapsOf(s)).not.toContain("album");
    expect(gapsOf(s)).not.toContain("year");
    expect(gapsOf(s)).not.toContain("cover");
  });
});

describe("buildProposals", () => {
  it("never proposes a value for a field that already has one", () => {
    const s = snapshot({ title: "Mine", artist: "Mine", meta: { ...emptyMeta(), album: "My Album", originalYear: 1990, extraYears: [{ year: 2000, kind: "remaster" }] } });
    const r = buildProposals(s, ev({ match: mbMatch({ title: "Other", artist: "Other", album: "Other Album" }) }));
    expect(fields(r)).not.toContain("title");
    expect(fields(r)).not.toContain("artist");
    expect(fields(r)).not.toContain("album");
    expect(fields(r)).not.toContain("year");
  });

  it("never touches a manually set field, and never proposes a genre", () => {
    const s = snapshot({ meta: { ...emptyMeta(), fieldSources: { album: "manual", albumArtist: "manual" } } });
    const r = buildProposals(s, ev({ match: mbMatch() }));
    expect(fields(r)).not.toContain("album");
    expect(fields(r)).not.toContain("albumArtist");
    expect(r.proposals.some((p) => (p.field as string) === "genre")).toBe(false);
  });

  it("fills a matched song's album facts, credit and years, each with a source and a confidence", () => {
    const r = buildProposals(snapshot(), ev({ match: mbMatch() }));
    expect(fields(r)).toEqual(["album", "albumArtist", "artistCredit", "trackNumber", "year"].sort());
    for (const p of r.proposals) {
      expect(p.source).toBe("musicbrainz");
      expect(p.confidence).toBeGreaterThan(0.9);
      expect(p.group).toBe("high");
    }
    expect(r.proposals.find((p) => p.field === "artistCredit")?.proposed).toBe("Artist feat. Guest");
    expect(r.proposals.find((p) => p.field === "year")?.proposed).toEqual({ originalYear: 1986, extra: [] });
  });

  it("prefers the file's own tags over a match, and fills a missing artist from them", () => {
    const r = buildProposals(snapshot({ artist: "Unknown Artist" }), ev({ file: { artist: "Real Artist", album: "File Album" }, match: mbMatch({ album: "Other" }) }));
    expect(r.proposals.find((p) => p.field === "artist")).toMatchObject({ proposed: "Real Artist", source: "file-tags" });
    expect(r.proposals.find((p) => p.field === "album")).toMatchObject({ proposed: "File Album", source: "file-tags" });
  });

  it("puts a weak match in review and a low one in skipped-by-default", () => {
    const medium = buildProposals(snapshot(), ev({ match: mbMatch({ confidence: 0.65 }) }));
    expect(medium.proposals.every((p) => p.group === "medium")).toBe(true);
    const low = buildProposals(snapshot(), ev({ match: mbMatch({ confidence: 0.3 }) }));
    expect(low.proposals.every((p) => p.group === "low" && p.decision === "skipped")).toBe(true);
    expect(medium.proposals.every((p) => p.decision === "pending")).toBe(true);
  });

  it("caps Discogs at medium", () => {
    const r = buildProposals(snapshot(), ev({ match: mbMatch({ source: "discogs", confidence: 0.99, artistCredit: null }) }));
    expect(r.proposals.length).toBeGreaterThan(0);
    expect(r.proposals.every((p) => p.confidence <= 0.65 && p.group !== "high")).toBe(true);
  });

  it("proposes a remaster year as two years in their kinds, and sends a conflict to review", () => {
    const r = buildProposals(snapshot({ title: "Song (Remastered 2014)" }), ev({ match: mbMatch({ releases: [album(1986), album(2014)] }), file: { year: 2014 } }));
    const year = r.proposals.find((p) => p.field === "year");
    expect(year?.proposed).toEqual({ originalYear: 1986, extra: [{ year: 2014, kind: "remaster" }] });
    const odd = buildProposals(snapshot(), ev({ match: mbMatch(), file: { year: 2012 } }));
    expect(odd.proposals.find((p) => p.field === "year")).toMatchObject({ group: "medium" });
    expect(odd.proposals.find((p) => p.field === "year")?.note).toBeTruthy();
  });

  it("fills the extra years of a song that already has its original year, without changing it", () => {
    const s = snapshot({ title: "Song (Remastered 2014)", meta: { ...emptyMeta(), originalYear: 1986 } });
    const r = buildProposals(s, ev({ match: mbMatch({ releases: [album(1986), album(2014)] }), file: { year: 2014 } }));
    expect(r.proposals.find((p) => p.field === "year")?.proposed).toEqual({ originalYear: 1986, extra: [{ year: 2014, kind: "remaster" }] });
  });

  it("proposes a cover: the embedded one at once, an archive one scaled by the match", () => {
    const emb = buildProposals(snapshot(), ev({ cover: { source: "embedded", previewDataUrl: "data:x" } }));
    expect(emb.proposals[0]).toMatchObject({ field: "cover", source: "file-tags", group: "high" });
    const caa = buildProposals(snapshot(), ev({ match: mbMatch({ confidence: 0.6 }), cover: { source: "coverartarchive", releaseMbid: "r" } }));
    expect(caa.proposals.find((p) => p.field === "cover")).toMatchObject({ source: "cover-art-archive", group: "medium" });
  });

  it("reports a song nothing matched as unmatched and invents nothing", () => {
    const r = buildProposals(snapshot({ title: "Bootleg Edit" }), ev());
    expect(r.proposals).toEqual([]);
    expect(r.unmatched).toBe(true);
  });

  it("reports a complete song as complete, not unmatched", () => {
    const s = snapshot({ tags: ["chill", "sad", "dark", "trap"], meta: { ...emptyMeta(), album: "A", albumArtist: "B", artistCredit: "C", trackNumber: 1, originalYear: 1990 }, cover: { source: "embedded", hash: "h", url600: "", url120: "", releaseMbid: null } });
    const r = buildProposals(s, ev());
    expect(r).toMatchObject({ proposals: [], complete: true, unmatched: false });
  });
});

describe("tag proposals", () => {
  const withTags = (choice: { moods: string[]; subgenres: string[]; source?: "llm" | "local"; unknown?: boolean }, tags: string[] = [], sources = 2) =>
    buildProposals(snapshot({ tags }), ev({
      tagChoice: { source: "llm", ...choice },
      tagCandidates: [{ name: "x", weight: 80, source: "lastfm-track" }, ...(sources > 1 ? [{ name: "y", weight: 50, source: "musicbrainz" as const }] : [])],
    })).proposals.find((p) => p.field === "tags");

  it("appends to the existing tags, keeping them, and every new one is a single lowercase word", () => {
    const p = withTags({ moods: ["chill", "sad", "dark"], subgenres: ["trap"] }, ["MyTag"]);
    expect(p?.proposed).toEqual(["MyTag", "chill", "sad", "dark", "trap"]);
    expect(p?.group).toBe("high");
  });

  it("proposes nothing when the model said unknown, and does not fill what is already there", () => {
    expect(withTags({ moods: [], subgenres: [], unknown: true })).toBeUndefined();
    expect(withTags({ moods: ["happy"], subgenres: ["drill"] }, ["chill", "sad", "dark", "trap"])).toBeUndefined();
  });

  it("is never high with fewer than three moods, and says so", () => {
    const p = withTags({ moods: ["chill"], subgenres: ["trap"] });
    expect(p?.group).not.toBe("high");
    expect(p?.note).toMatch(/none were guessed/);
    expect(tagConfidence({ choice: { moods: [], subgenres: [], source: "llm" }, moods: 2, sources: 2, topScore: 1 })).toBeLessThanOrEqual(0.7);
  });

  it("caps the list at 12", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => "tag" + "abcdefghijk"[i]);
    const p = withTags({ moods: ["chill", "sad", "dark"], subgenres: ["trap"] }, eleven);
    expect((p?.proposed as string[]).length).toBe(12);
  });
});
