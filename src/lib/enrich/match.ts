/**
 * How sure the job is that a database record is the song it holds: title, artist and length compared, a version mismatch (a remix against a
 * studio cut, a live take) pulling it down, and a cap that keeps a length that is far off out of the "high" group. Pure.
 */
import { aliasKey } from "@/lib/genres";
import { cleanTitle, isUnknownArtist, primaryArtist, sameName } from "@/lib/genre/names";
import { detectVersionMarkers, hasMarker } from "@/lib/enrich/years";

export interface MatchCandidate {
  title: string;
  /** Every artist in the credit. */
  artists: string[];
  lengthSec?: number | null;
  /** The service's own 0-100 search score, when it gives one. */
  searchScore?: number | null;
}

function tokens(s: string): string[] {
  return aliasKey(s).split(" ").filter(Boolean);
}

/** 0-1: 1 when the names match once case, accents and punctuation are ignored, else the share of words they have in common. */
export function nameSimilarity(a: string, b: string): number {
  if (sameName(a, b)) return 1;
  const x = new Set(tokens(a));
  const y = new Set(tokens(b));
  if (x.size === 0 || y.size === 0) return 0;
  let both = 0;
  for (const t of x) if (y.has(t)) both++;
  return both / Math.max(x.size, y.size);
}

function durationSimilarity(a: number | null | undefined, b: number | null | undefined): number | null {
  if (!a || !b || a <= 0 || b <= 0) return null;
  const diff = Math.abs(a - b);
  return diff <= 3 ? 1 : diff <= 6 ? 0.8 : diff <= 12 ? 0.5 : diff <= 25 ? 0.2 : 0;
}

/** The longest a length can differ before a match may no longer be "high". */
export const DURATION_CAP_SECONDS = 15;
export const CAPPED_CONFIDENCE = 0.79;
/** The most a title-only match (the song has no artist) is worth when its length does not agree: low. */
export const UNKNOWN_ARTIST_NO_LENGTH = 0.45;

/**
 * 0-1 confidence that `candidate` is the song described by `track`. A different version (the song's title says remix and the candidate's does
 * not, or the reverse; the same for live) caps it under the high line, and so does a length more than 15 seconds off.
 */
export function scoreMatch(track: { title: string; artist: string; durationSec: number }, candidate: MatchCandidate): number {
  if (isUnknownArtist(track.artist)) {
    // Nothing to compare the artist with: the title and the length alone cannot make a "high" match, and a title alone ("Untitled", "Intro") is
    // only worth a look (medium) when the length agrees too; otherwise it is low and skipped by default.
    const t = nameSimilarity(cleanTitle(track.title), cleanTitle(candidate.title));
    const sameLength = durationSimilarity(track.durationSec, candidate.lengthSec) === 1;
    return Math.min(sameLength ? CAPPED_CONFIDENCE : UNKNOWN_ARTIST_NO_LENGTH, t * 0.7);
  }
  const titleSim = nameSimilarity(cleanTitle(track.title), cleanTitle(candidate.title));
  const wanted = primaryArtist(track.artist);
  const artistSim = Math.max(0, ...candidate.artists.map((a) => nameSimilarity(wanted, primaryArtist(a))), ...candidate.artists.map((a) => nameSimilarity(track.artist, a)));
  const dur = durationSimilarity(track.durationSec, candidate.lengthSec);
  const search = candidate.searchScore != null ? Math.max(0, Math.min(100, candidate.searchScore)) / 100 : 0.8;
  let score = 0.45 * titleSim + 0.35 * artistSim + 0.12 * (dur ?? 0.6) + 0.08 * search;
  if (dur === 0 || (track.durationSec > 0 && candidate.lengthSec && Math.abs(track.durationSec - candidate.lengthSec) > DURATION_CAP_SECONDS)) score = Math.min(score, CAPPED_CONFIDENCE);
  const mine = detectVersionMarkers(track.title);
  const theirs = detectVersionMarkers(candidate.title);
  for (const kind of ["remix", "live"] as const) {
    if (hasMarker(mine, kind) !== hasMarker(theirs, kind)) score = Math.min(score, CAPPED_CONFIDENCE);
  }
  return Math.max(0, Math.min(1, Math.round(score * 1000) / 1000));
}
