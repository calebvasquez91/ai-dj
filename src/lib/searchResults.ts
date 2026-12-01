// What the Search page shows besides the plain list of songs: the artists behind the songs (a credit like "Kendrick Lamar ft Ink, Roddy Ricch & Sam Dew" is three artists),
// and which single result to feature at the top. Pure, so it is tested; the page itself is components/SearchResultsView.tsx.
import { tokenizeQuery } from "@/lib/search";
import type { Playlist, Track } from "@/types/music";

/** One artist and every song they are credited on. */
export interface ArtistEntry {
  name: string;
  tracks: Track[];
}

/** Names that contain a separator but are one artist; kept whole when a credit is split. Lower case. */
const WHOLE_NAMES = [
  "tyler, the creator",
  "earth, wind & fire",
  "earth, wind and fire",
  "simon & garfunkel",
  "hall & oates",
  "mumford & sons",
  "florence + the machine",
  "crosby, stills & nash",
  "gladys knight & the pips",
  "kool & the gang",
  "brooks & dunn",
  "the mamas & the papas",
  "wisin & yandel",
  "wisin y yandel",
  "zion & lennox",
  "zion y lennox",
  "jowell & randy",
  "alexis & fido",
  "alexis y fido",
  "baby rasta & gringo",
  "baby rasta y gringo",
  "chase & status",
  "chase and status",
  "above & beyond",
  "years & years",
  "dimitri vegas & like mike",
  "tegan and sara",
  "ashford & simpson",
  "sam & dave",
  "peaches & herb",
  "big & rich",
  "marcus & martinus",
];

/** Whether the name at `at` in `text` stands as whole words (not in the middle of a longer word). */
function isWholeAt(text: string, at: number, length: number): boolean {
  const letter = /[\p{L}\p{N}]/u;
  const before = at > 0 ? text[at - 1] : "";
  const after = at + length < text.length ? text[at + length] : "";
  return !(before && letter.test(before)) && !(after && letter.test(after));
}

/** What separates the artists of a credit: "ft", "feat", "featuring", "with", "vs", "x" and the Spanish "y" between words, "&", "and", and commas. */
const SEPARATOR = /\s+(?:ft\.?|feat\.?|featuring|with|vs\.?|x|y)\s+|\s*&\s*|\s+and\s+|\s*,\s*/i;

/** The artists named in a credit, each once, in the order given ("A ft B & C" gives A, B and C). An empty or unknown credit gives none. */
export function splitArtists(credit: string): string[] {
  // Some files carry "Artist - Title" in the artist field: only what comes before the dash is the artist.
  const text = credit.trim().split(/\s+[-–—]\s+/)[0].trim();
  if (!text) return [];
  const lower = text.toLowerCase();
  // The names that are kept whole are cut out first; what lies between them is split at the separators.
  const spans = WHOLE_NAMES.map((name) => ({ at: lower.indexOf(name), length: name.length }))
    .filter((span) => span.at >= 0 && isWholeAt(lower, span.at, span.length))
    .sort((a, b) => a.at - b.at);
  const parts: string[] = [];
  let position = 0;
  for (const span of spans) {
    if (span.at < position) continue; // overlaps one already taken
    parts.push(...text.slice(position, span.at).split(SEPARATOR), text.slice(span.at, span.at + span.length));
    position = span.at + span.length;
  }
  parts.push(...text.slice(position).split(SEPARATOR));

  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of parts) {
    const name = part.trim();
    const key = name.toLowerCase();
    if (!name || key === "unknown artist" || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

/** Every artist in the library with the songs they are on, most songs first (ties by name). */
export function artistEntries(tracks: readonly Track[]): ArtistEntry[] {
  const byKey = new Map<string, ArtistEntry>();
  for (const track of tracks) {
    for (const name of splitArtists(track.artist)) {
      const key = name.toLowerCase();
      const entry = byKey.get(key);
      if (entry) entry.tracks.push(track);
      else byKey.set(key, { name, tracks: [track] });
    }
  }
  return [...byKey.values()].sort((a, b) => b.tracks.length - a.tracks.length || a.name.localeCompare(b.name));
}

/** The songs with the ones by `artist` first (each group keeps its own order), so a search for an artist leads with that artist's songs rather than songs that merely mention the name. */
export function songsLedByArtist(songs: readonly Track[], artist: ArtistEntry): Track[] {
  const ids = new Set(artist.tracks.map((t) => t.id));
  return [...songs.filter((t) => ids.has(t.id)), ...songs.filter((t) => !ids.has(t.id))];
}

export type ResultsTab = "all" | "songs" | "artists" | "playlists";

/** The chip named in the address (?tab=), or All for none or nonsense. */
export function parseResultsTab(raw: string | null | undefined): ResultsTab {
  return raw === "songs" || raw === "artists" || raw === "playlists" ? raw : "all";
}

/**
 * The address of a view of the results: the search, plus the chip or the artist being shown (an artist wins over a chip; All is the plain search). Keeping them in the address
 * is what lets the Back button step from an artist to the results to the chips instead of leaving the page.
 */
export function resultsHref(query: string, view: { tab?: ResultsTab; artist?: string | null } = {}): string {
  const params = new URLSearchParams({ q: query });
  if (view.artist) params.set("artist", view.artist);
  else if (view.tab && view.tab !== "all") params.set("tab", view.tab);
  return `/search?${params.toString()}`;
}

export type TopResult = { kind: "artist"; artist: ArtistEntry } | { kind: "playlist"; playlist: Playlist } | { kind: "song"; track: Track };

/**
 * The one result to feature at the top, or null when there is nothing. The artist when the query is the artist's name or the start of it (or the artist's name starts with
 * it), a playlist when the query is its whole name, otherwise the best song. `artists`, `playlists` and `songs` are the ranked matches, best first.
 */
export function pickTopResult(query: string, found: { artists: readonly ArtistEntry[]; playlists: readonly Playlist[]; songs: readonly Track[] }): TopResult | null {
  const words = (text: string) => tokenizeQuery(text).join(" ");
  const q = words(query);
  if (!q) return null;
  const artist = found.artists[0];
  if (artist) {
    const name = words(artist.name);
    if (name === q || name.startsWith(q) || q.startsWith(name)) return { kind: "artist", artist };
  }
  const playlist = found.playlists.find((p) => words(p.name) === q);
  if (playlist) return { kind: "playlist", playlist };
  if (found.songs[0]) return { kind: "song", track: found.songs[0] };
  if (artist) return { kind: "artist", artist };
  return null;
}
