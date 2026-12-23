/**
 * Turns what the providers found about a song into the per-field proposals the admin reviews. Pure, and the place the job's rules are kept:
 *  - it only FILLS GAPS: a field that already has a value is never proposed again, and a field marked "manual" (or years marked "confirmed", or a
 *    cover a person set or removed) is locked even when it is empty;
 *  - the genre is not a field here at all (it is read for context only);
 *  - nothing is invented: a field with no evidence has no proposal, and a song nothing matched is "unmatched", not guessed at;
 *  - every proposal carries its source and a 0-1 confidence, and sorts into high (0.8 and up), medium or low (skipped by default).
 */
import { isMissingText } from "@/lib/adminMusic";
import { MAX_TAGS, MOODS_MAX, MOODS_MIN, SUBGENRES_MAX, SUBGENRES_MIN, groupOf, type CoverProposal, type EnrichField, type EnrichSource, type FieldProposal, type RawTag, type TrackSnapshot, type YearValue } from "@/lib/enrich/types";
import { filterMoodsByAudio, isMoodWord, isSubgenreWord, isTagWord, mergeTags } from "@/lib/enrich/tags";
import { resolveYears, type ReleaseFact } from "@/lib/enrich/years";

export interface FileFacts {
  title?: string | null;
  artist?: string | null;
  albumArtist?: string | null;
  album?: string | null;
  trackNumber?: number | null;
  year?: number | null;
  /** The file's "original release" tag (TORY / ORIGINALDATE), which is more than the year of this copy. */
  originalYear?: number | null;
  recordingMbid?: string | null;
  releaseMbid?: string | null;
  releaseGroupMbid?: string | null;
}

/** A database record the song was matched to, with how sure the match is. */
export interface MatchFacts {
  source: "file-tags" | "acoustid" | "musicbrainz" | "discogs";
  confidence: number;
  title?: string | null;
  /** The whole credit, "A feat. B". */
  artistCredit?: string | null;
  /** The first artist of the credit. */
  artist?: string | null;
  album?: string | null;
  albumArtist?: string | null;
  trackNumber?: number | null;
  recordingFirstYear?: number | null;
  releases?: ReleaseFact[];
  remixOfYear?: number | null;
  recordingMbid?: string | null;
  releaseMbid?: string | null;
  releaseGroupMbid?: string | null;
}

export interface TagChoice {
  moods: string[];
  subgenres: string[];
  source: "llm" | "local";
  /** The model was asked and answered "unknown". */
  unknown?: boolean;
}

export interface Evidence {
  file: FileFacts | null;
  match: MatchFacts | null;
  tagCandidates: RawTag[];
  tagChoice: TagChoice | null;
  cover: CoverProposal | null;
}

export const EMPTY_EVIDENCE: Evidence = { file: null, match: null, tagCandidates: [], tagChoice: null, cover: null };

/** A field the job must not touch: marked "manual", or a person's decision about years or the cover. */
export function isLocked(snapshot: TrackSnapshot, field: EnrichField): boolean {
  const sources = snapshot.meta?.fieldSources ?? {};
  if (sources[field] === "manual") return true;
  if (field === "year" && snapshot.meta?.yearStatus === "confirmed") return true;
  if (field === "cover" && snapshot.cover && (snapshot.cover.source === "manual" || snapshot.cover.source === "none")) return true;
  return false;
}

const countWhere = (tags: readonly string[], ok: (t: string) => boolean) => tags.filter((t) => ok(t.toLowerCase())).length;

/** How many mood and subgenre tags the song has already. */
export function tagCounts(tags: readonly string[]): { moods: number; subgenres: number } {
  return { moods: countWhere(tags, isMoodWord), subgenres: countWhere(tags, isSubgenreWord) };
}

/** Which fields are empty (and not locked): what "missing-only" scope looks for. */
export function gapsOf(snapshot: TrackSnapshot): EnrichField[] {
  const m = snapshot.meta;
  const gaps: EnrichField[] = [];
  if (isMissingText(snapshot.title)) gaps.push("title");
  if (isMissingText(snapshot.artist)) gaps.push("artist");
  if (!m?.artistCredit) gaps.push("artistCredit");
  if (!m?.albumArtist) gaps.push("albumArtist");
  if (!m?.album) gaps.push("album");
  if (m?.trackNumber == null) gaps.push("trackNumber");
  // The cover gap is real only when there is no cover row at all (a removed or hand-set cover has one, and is locked).
  if (snapshot.cover == null) gaps.push("cover");
  if (m?.originalYear == null) gaps.push("year");
  const counts = tagCounts(snapshot.tags);
  if (snapshot.tags.length < MAX_TAGS && (counts.moods < MOODS_MIN || counts.subgenres < SUBGENRES_MIN)) gaps.push("tags");
  return gaps.filter((f) => !isLocked(snapshot, f));
}

/** True when anything is missing that the job could fill. */
export function needsEnrichment(snapshot: TrackSnapshot): boolean {
  return gapsOf(snapshot).length > 0;
}

function propose(
  field: EnrichField,
  current: FieldProposal["current"],
  proposed: FieldProposal["proposed"],
  source: EnrichSource,
  confidence: number,
  note?: string
): FieldProposal {
  const c = Math.max(0, Math.min(1, Math.round(confidence * 1000) / 1000));
  const group = groupOf(c);
  return { field, current, proposed, source, confidence: c, group, ...(note ? { note } : {}), decision: group === "low" ? "skipped" : "pending" };
}

/** What a text value of file tags is worth: the song's own file, so nearly certain. */
export const FILE_TAG_CONFIDENCE = 0.9;
/** A recording id written in the file by a tagger (MusicBrainz Picard) names the recording exactly. */
export const FILE_MBID_CONFIDENCE = 0.97;
/** Discogs only answers by text and has no recording ids, so what it says is never above medium. */
export const DISCOGS_MAX_CONFIDENCE = 0.65;

/** How sure the tags are, from where they came from. Fewer than three moods is never high. */
export function tagConfidence(args: { choice: TagChoice; moods: number; sources: number; topScore: number }): number {
  let c = args.choice.source === "llm" ? 0.74 : 0.66;
  if (args.sources >= 2) c += 0.1;
  if (args.topScore >= 0.6) c += 0.05;
  if (args.moods < MOODS_MIN) c = Math.min(c, 0.7);
  return Math.min(0.9, c);
}

/** A match's confidence as the fields it fills may claim it: Discogs never above medium. */
function matchConfidence(match: MatchFacts): number {
  return match.source === "discogs" ? Math.min(DISCOGS_MAX_CONFIDENCE, match.confidence) : match.confidence;
}

export interface ProposalResult {
  proposals: FieldProposal[];
  /** Something is missing and nothing the job found could fill any of it. */
  unmatched: boolean;
  /** Nothing is missing at all. */
  complete: boolean;
}

function dedupeText(a: string | null | undefined): string | null {
  const t = (a ?? "").replace(/\s+/g, " ").trim();
  return t === "" ? null : t;
}

export function buildProposals(snapshot: TrackSnapshot, evidence: Evidence): ProposalResult {
  const gaps = new Set(gapsOf(snapshot));
  const complete = gaps.size === 0;
  // A song with its original year can still have no extra years noted (a remaster's, a remix's): those are filled when the sources show one.
  if (!gaps.has("year") && snapshot.meta?.extraYears.length === 0 && !isLocked(snapshot, "year")) gaps.add("year");
  const out: FieldProposal[] = [];
  const { file, match } = evidence;
  const meta = snapshot.meta;
  const text = (v: string | null | undefined) => dedupeText(v);

  // A value from the file's own tags beats one from a database match (it is the song's own copy); the match fills what the file lacks.
  const pickText = (fileValue: string | null | undefined, matchValue: string | null | undefined): { value: string; source: EnrichSource; confidence: number } | null => {
    const f = text(fileValue);
    if (f) return { value: f, source: "file-tags", confidence: FILE_TAG_CONFIDENCE };
    const m = text(matchValue);
    if (m && match) return { value: m, source: match.source === "file-tags" ? "musicbrainz" : match.source, confidence: matchConfidence(match) };
    return null;
  };

  if (gaps.has("title")) {
    const p = pickText(file?.title, match?.title);
    if (p && p.value !== snapshot.title) out.push(propose("title", snapshot.title, p.value, p.source, p.confidence));
  }
  if (gaps.has("artist")) {
    const p = pickText(file?.artist, match?.artist);
    if (p && p.value !== snapshot.artist) out.push(propose("artist", snapshot.artist, p.value, p.source, p.confidence));
  }
  if (gaps.has("artistCredit") && match) {
    const credit = text(match.artistCredit);
    // Only a credit that says more than the artist field already does is worth keeping ("A feat. B" against "A").
    if (credit && credit.toLowerCase() !== snapshot.artist.trim().toLowerCase() && /\b(?:feat\.?|ft\.?|featuring|with|&|,|x)\b/i.test(credit)) {
      out.push(propose("artistCredit", null, credit, match.source === "file-tags" ? "musicbrainz" : match.source, matchConfidence(match)));
    }
  }
  for (const field of ["albumArtist", "album"] as const) {
    if (!gaps.has(field)) continue;
    const p = pickText(file?.[field], match?.[field]);
    if (p) out.push(propose(field, null, p.value, p.source, p.confidence));
  }
  if (gaps.has("trackNumber")) {
    const n = file?.trackNumber ?? match?.trackNumber ?? null;
    if (n != null && Number.isInteger(n) && n > 0 && n < 1000) {
      const fromFile = file?.trackNumber != null;
      out.push(propose("trackNumber", null, n, fromFile ? "file-tags" : match!.source === "file-tags" ? "musicbrainz" : match!.source, fromFile ? FILE_TAG_CONFIDENCE : matchConfidence(match!)));
    }
  }

  if (gaps.has("cover") && evidence.cover) {
    const c = evidence.cover;
    const confidence = c.source === "embedded" ? 0.95 : Math.min(0.95, (match ? matchConfidence(match) : 0) * 0.95);
    out.push(propose("cover", null, c, c.source === "embedded" ? "file-tags" : "cover-art-archive", confidence, c.source === "coverartarchive" ? "front cover of the original release" : undefined));
  }

  if (gaps.has("year")) {
    const resolved = resolveYears({
      title: snapshot.title,
      recordingFirstYear: match?.recordingFirstYear ?? file?.originalYear ?? null,
      releases: match?.releases ?? [],
      fileYear: file?.year ?? null,
      remixOfYear: match?.remixOfYear ?? null,
    });
    const have: YearValue = { originalYear: meta?.originalYear ?? null, extra: meta?.extraYears ?? [] };
    const value = resolved.value;
    const onlyExtras = have.originalYear != null;
    const proposed: YearValue = onlyExtras ? { originalYear: have.originalYear, extra: value.extra } : value;
    const usable = onlyExtras ? value.extra.length > 0 && have.extra.length === 0 : value.originalYear != null || value.extra.length > 0;
    if (usable) {
      const baseConfidence = match ? matchConfidence(match) : file?.originalYear != null ? 0.85 : 0.6;
      const source: EnrichSource = match ? (match.source === "file-tags" ? "musicbrainz" : match.source) : "file-tags";
      let confidence = baseConfidence * resolved.agreement;
      let note = resolved.conflict;
      if (onlyExtras && value.originalYear != null && value.originalYear !== have.originalYear) {
        note = `${note ? `${note}; ` : ""}the sources say the original year is ${value.originalYear}; the year already on file (${have.originalYear}) is kept`;
        confidence = Math.min(confidence, 0.7);
      }
      out.push(propose("year", have, proposed, source, confidence, note));
    }
  }

  if (gaps.has("tags") && evidence.tagChoice && !evidence.tagChoice.unknown) {
    const counts = tagCounts(snapshot.tags);
    const room = {
      moods: Math.max(0, MOODS_MAX - counts.moods),
      subgenres: Math.max(0, SUBGENRES_MAX - counts.subgenres),
    };
    const wantMoods = counts.moods < MOODS_MIN ? filterMoodsByAudio(evidence.tagChoice.moods.filter((m) => isMoodWord(m)), { bpm: snapshot.bpm, energy: snapshot.energy }).slice(0, room.moods) : [];
    const wantSubs = counts.subgenres < SUBGENRES_MIN ? evidence.tagChoice.subgenres.filter((s) => isTagWord(s) && isSubgenreWord(s)).slice(0, room.subgenres) : [];
    const { tags, added } = mergeTags(snapshot.tags, [...wantMoods, ...wantSubs]);
    if (added.length > 0) {
      const sources = new Set(evidence.tagCandidates.map((t) => t.source.startsWith("lastfm") ? "lastfm" : t.source)).size;
      const topScore = Math.max(0, ...evidence.tagCandidates.map((t) => t.weight / 100));
      const totalMoods = counts.moods + wantMoods.length;
      const confidence = tagConfidence({ choice: evidence.tagChoice, moods: totalMoods, sources, topScore });
      const note = totalMoods < MOODS_MIN ? `only ${totalMoods} mood${totalMoods === 1 ? "" : "s"} could be supported (3 to 6 wanted); none were guessed` : undefined;
      out.push(propose("tags", [...snapshot.tags], tags, evidence.tagChoice.source === "llm" ? "llm" : "lastfm", confidence, note));
    }
  }

  return { proposals: out, unmatched: !complete && out.length === 0, complete };
}
