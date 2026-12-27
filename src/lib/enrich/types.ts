/**
 * The shared shapes of the metadata enrichment job (src/lib/enrich/): what a song looks like to the job, what the providers found, and the
 * per-field proposals the admin reviews. Pure types and constants: no database, no network.
 *
 * The one rule everything here keeps: THE GENRE IS NEVER CHANGED. Genre is read for context only (it appears in TrackSnapshot) and is
 * not a member of ENRICH_FIELDS, so no proposal, no write and no revert can name it.
 */

/** Every field the job may propose. "genre" is deliberately absent. */
export const ENRICH_FIELDS = ["title", "artist", "artistCredit", "albumArtist", "album", "trackNumber", "cover", "year", "tags"] as const;
export type EnrichField = (typeof ENRICH_FIELDS)[number];

export function isEnrichField(value: unknown): value is EnrichField {
  return typeof value === "string" && (ENRICH_FIELDS as readonly string[]).includes(value);
}

/** Where a proposed value came from, in the order the job tries them. */
export type EnrichSource = "file-tags" | "acoustid" | "musicbrainz" | "discogs" | "lastfm" | "llm" | "cover-art-archive" | "audio" | "manual";

export type YearKind = "remaster" | "remix" | "re-release" | "compilation";
export const YEAR_KINDS: readonly YearKind[] = ["remaster", "remix", "re-release", "compilation"];

/** An additional year beside the original one, with why it exists. */
export interface YearEntry {
  year: number;
  kind: YearKind;
}

/** A song's years: the earliest legitimate release of the recording, and the other years of the versions people hold. */
export interface YearValue {
  originalYear: number | null;
  extra: YearEntry[];
}

export type ConfidenceGroup = "high" | "medium" | "low";
/** At or above: applied by "Approve all high". Below it a person looks (spec: nothing under 0.8 is accepted without review). */
export const HIGH_MIN = 0.8;
/** At or above (and under HIGH_MIN): shown for review. Under it: skipped by default. */
export const MEDIUM_MIN = 0.5;

export function groupOf(confidence: number): ConfidenceGroup {
  if (confidence >= HIGH_MIN) return "high";
  if (confidence >= MEDIUM_MIN) return "medium";
  return "low";
}

export type Decision = "pending" | "approved" | "skipped";

/** A cover the job found: where it would come from, with a small preview for the review screen. The full image is fetched again when applied. */
export interface CoverProposal {
  source: "embedded" | "coverartarchive";
  releaseMbid?: string | null;
  releaseGroupMbid?: string | null;
  /** A 120 px JPEG as a data address, only for the review screen. */
  previewDataUrl?: string;
}

export type ProposedValue = string | number | string[] | YearValue | CoverProposal | null;

/** One proposed change to one field of one song: the diff row the admin sees. */
export interface FieldProposal {
  field: EnrichField;
  current: ProposedValue;
  proposed: ProposedValue;
  source: EnrichSource;
  confidence: number;
  group: ConfidenceGroup;
  /** Why it is not higher (a conflict, a weak match), shown beside the row. */
  note?: string;
  /** "high" rows are approved by "Approve all high"; low rows start skipped. */
  decision: Decision;
  /** True when the admin typed this value in the review screen. */
  edited?: boolean;
  /** True once an approved proposal has been written to the library (it is not written twice). */
  applied?: boolean;
}

/** What the job knows about a song before it looks anything up. */
export interface TrackSnapshot {
  id: string;
  title: string;
  artist: string;
  durationSec: number;
  /** The tags it has now (preserved: the job only appends). */
  tags: string[];
  /** Context only. Never written. */
  genre: string | null;
  genreStatus: string | null;
  /** The Audio Engineer's tempo and loudness (0-1 mean of the waveform), null when the song was never analysed. */
  bpm: number | null;
  energy: number | null;
  meta: {
    album: string | null;
    albumArtist: string | null;
    trackNumber: number | null;
    artistCredit: string | null;
    originalYear: number | null;
    extraYears: YearEntry[];
    yearStatus: string;
    /** field -> where its value came from; "manual" locks it. */
    fieldSources: Record<string, string>;
  } | null;
  cover: { source: string; hash: string } | null;
}

export interface SourceLog {
  source: string;
  ran: boolean;
  /** Found something this source is responsible for. */
  hit: boolean;
  ms: number;
  note?: string;
}

/** The tags a source gave for a song, before they are sorted into moods and subgenres. weight is 0-100. */
export interface RawTag {
  name: string;
  weight: number;
  source: "lastfm-track" | "lastfm-artist" | "musicbrainz" | "file";
}

/** The most tags a song carries. */
export const MAX_TAGS = 12;
export const MOODS_MIN = 3;
export const MOODS_MAX = 6;
export const SUBGENRES_MIN = 1;
export const SUBGENRES_MAX = 4;
