// What the Search page shows besides the plain list of songs: the artists behind the songs (a credit like "Kendrick Lamar ft Ink, Roddy Ricch & Sam Dew" is three artists),
// and which single result to feature at the top. Pure, so it is tested; the page itself is components/SearchResultsView.tsx.
import { artistKey, splitArtists } from "@/lib/artistCredit";
import { tokenizeQuery } from "@/lib/search";
import type { Playlist, Track } from "@/types/music";

/** One artist and every song they are credited on. */
export interface ArtistEntry {
  name: string;
  tracks: Track[];
}

// Where one name in a credit ends and the next begins is decided in one place.
export { splitArtists };

/** The spelling most songs use; of two used equally, the one with its punctuation ("AC/DC" over "AC DC"), else the first seen. */
function usualSpelling(spellings: ReadonlyMap<string, number>): string {
  const marks = (name: string) => name.replace(/[\p{L}\p{N}\s]/gu, "").length;
  return [...spellings].reduce((best, next) => (next[1] > best[1] || (next[1] === best[1] && marks(next[0]) > marks(best[0])) ? next : best))[0];
}

/** Every artist in the library with the songs they are on, most songs first (ties by name). Spellings of one name are one artist, shown as most often written. */
export function artistEntries(tracks: readonly Track[]): ArtistEntry[] {
  const byKey = new Map<string, { tracks: Track[]; spellings: Map<string, number> }>();
  for (const track of tracks) {
    for (const name of splitArtists(track.artist)) {
      const key = artistKey(name);
      let entry = byKey.get(key);
      if (!entry) byKey.set(key, (entry = { tracks: [], spellings: new Map() }));
      entry.tracks.push(track);
      entry.spellings.set(name, (entry.spellings.get(name) ?? 0) + 1);
    }
  }
  return [...byKey.values()]
    .map((entry) => ({ name: usualSpelling(entry.spellings), tracks: entry.tracks }))
    .sort((a, b) => b.tracks.length - a.tracks.length || a.name.localeCompare(b.name));
}

/** The artist called `name`, however it is spelled there, or null when the library has none of their songs. */
export function findArtist(entries: readonly ArtistEntry[], name: string): ArtistEntry | null {
  const key = artistKey(name);
  return entries.find((entry) => artistKey(entry.name) === key) ?? null;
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
