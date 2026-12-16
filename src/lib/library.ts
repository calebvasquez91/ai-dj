/**
 * Library groupings for the Library and Search screens: artists, liked songs, the most-used tags, and which segment of
 * the Library the URL asks for. Pure, so the rules are tested; the screens only lay them out.
 */
import { artistEntries, splitArtists } from "@/lib/searchResults";
import type { Track } from "@/types/music";

export type LibraryView = "songs" | "artists" | "genres" | "review" | "liked" | "fx";

export const LIBRARY_VIEWS: readonly { id: LibraryView; label: string }[] = [
  { id: "songs", label: "Songs" },
  { id: "artists", label: "Artists" },
  { id: "genres", label: "Genres" },
  { id: "review", label: "Genre review" },
  { id: "liked", label: "Liked" },
  { id: "fx", label: "FX" },
];

/** The segment named by a `?view=` value, Songs when it is missing or not one of them. */
export function parseLibraryView(value: string | null | undefined): LibraryView {
  return LIBRARY_VIEWS.some((v) => v.id === value) ? (value as LibraryView) : "songs";
}

export interface ArtistGroup {
  name: string;
  tracks: Track[];
}

const UNKNOWN_ARTIST = "Unknown artist";

/**
 * The library by artist, grouped as the artist pages are (lib/searchResults: a song with several artists is under each of them), songs in library order within each,
 * artists A to Z with the songs that name nobody under "Unknown artist" last.
 */
export function artistsOf(tracks: readonly Track[]): ArtistGroup[] {
  const groups: ArtistGroup[] = artistEntries(tracks).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const unnamed = tracks.filter((t) => splitArtists(t.artist).length === 0);
  return unnamed.length > 0 ? [...groups, { name: UNKNOWN_ARTIST, tracks: unnamed }] : groups;
}

/** The liked songs that are still in the library, newest like first (`likedIds` order). */
export function likedTracks(library: readonly Track[], likedIds: readonly string[]): Track[] {
  const byId = new Map(library.map((t) => [t.id, t]));
  const result: Track[] = [];
  for (const id of likedIds) {
    const track = byId.get(id);
    if (track) result.push(track);
  }
  return result;
}

/** The tags used most across the library, most used first (alphabetical on a tie), the first spelling seen shown. */
export function topTags(tracks: readonly Track[], limit = 12): { tag: string; count: number }[] {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const track of tracks) {
    const seenHere = new Set<string>();
    for (const raw of track.tags ?? []) {
      const tag = raw.trim();
      const key = tag.toLowerCase();
      if (!tag || seenHere.has(key)) continue;
      seenHere.add(key);
      const entry = counts.get(key);
      if (entry) entry.count++;
      else counts.set(key, { tag, count: 1 });
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, undefined, { sensitivity: "base" }))
    .slice(0, limit);
}
