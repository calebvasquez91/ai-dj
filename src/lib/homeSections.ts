/**
 * What the Home screen shows, as plain functions of the library, the play history and the playlists: the rows, the quick
 * grid, the filter chips. Pure, so the rules are tested; app/(app)/page.tsx only lays them out.
 */
import type { Mood } from "@/lib/moods";
import { genresOfTrack } from "@/lib/genreLibrary";
import type { Playlist, Track } from "@/types/music";

/** Most-recently-played first, deduped by track id: `history` is append-order (oldest first). */
export function recentlyPlayed(history: readonly Track[], limit: number): Track[] {
  const seen = new Set<string>();
  const result: Track[] = [];
  for (let i = history.length - 1; i >= 0 && result.length < limit; i--) {
    const track = history[i];
    if (seen.has(track.id)) continue;
    seen.add(track.id);
    result.push(track);
  }
  return result;
}

/** The newest additions first. */
export function recentlyAdded(library: readonly Track[], limit: number): Track[] {
  return [...library].sort((a, b) => b.addedAt - a.addedAt).slice(0, limit);
}

/** How many songs the quick-picks grid holds: three pages of 3 x 3. */
export const QUICK_PICKS_LIMIT = 27;

/** Points a library song earns per genre it shares with what was played lately (artists and tags earn one each). */
const GENRE_AFFINITY_WEIGHT = 1.5;

/** The genres (resolved: a person's own first) of what was played lately, with how many plays each, read from the library's copy of each track since a played copy may predate its classification. */
function lateGenres(library: readonly Track[], lately: readonly Track[]): Map<string, number> {
  const byId = new Map(library.map((t) => [t.id, t]));
  const counts = new Map<string, number>();
  for (const played of lately) {
    for (const g of genresOfTrack(byId.get(played.id) ?? played)) counts.set(g.genre, (counts.get(g.genre) ?? 0) + 1);
  }
  return counts;
}

/** Library songs that share genres with what was played lately, the strongest overlap first (newest first on a tie); empty when nothing played has a genre. */
function genreAffinityPicks(library: readonly Track[], history: readonly Track[], limit: number): Track[] {
  const lately = recentlyPlayed(history, 20);
  const genres = lateGenres(library, lately);
  if (genres.size === 0) return [];
  const playedIds = new Set(recentlyPlayed(history, 12).map((t) => t.id));
  return library
    .filter((t) => !playedIds.has(t.id) && t.playPreference !== "do-not")
    .map((t) => ({ t, score: genresOfTrack(t).reduce((sum, g) => sum + (genres.get(g.genre) ?? 0) * g.confidence, 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.t.addedAt - a.t.addedAt)
    .slice(0, limit)
    .map((x) => x.t);
}

/**
 * What to offer first: what was played lately, then a few songs in the genres that were played, then what was added lately,
 * with no song twice. With no genre data the middle step is empty and it is just played, then added.
 */
export function quickPicks(library: readonly Track[], history: readonly Track[], limit = QUICK_PICKS_LIMIT): Track[] {
  const seen = new Set<string>();
  const picks: Track[] = [];
  for (const track of [...recentlyPlayed(history, limit), ...genreAffinityPicks(library, history, Math.floor(limit / 3)), ...recentlyAdded(library, limit)]) {
    if (seen.has(track.id) || picks.length >= limit) continue;
    seen.add(track.id);
    picks.push(track);
  }
  return picks;
}

/**
 * Songs like the ones played lately: each library song scores a point for an artist and for every tag it shares with the
 * last twenty plays, and up to 1.5 for each genre it shares with them (resolved genres: a person's own decide), and the highest scores come first (newest first on a tie). Songs played lately are never offered
 * back; with nothing played there is nothing to be "like", so the row is empty.
 */
export function mixedForYou(library: readonly Track[], history: readonly Track[], limit = 12): Track[] {
  const lately = recentlyPlayed(history, 20);
  if (lately.length === 0) return [];
  const artists = new Map<string, number>();
  const tags = new Map<string, number>();
  for (const t of lately) {
    const artist = t.artist.trim().toLowerCase();
    if (artist) artists.set(artist, (artists.get(artist) ?? 0) + 1);
    for (const tag of new Set((t.tags ?? []).map((x) => x.trim().toLowerCase()))) {
      if (tag) tags.set(tag, (tags.get(tag) ?? 0) + 1);
    }
  }
  const playedIds = new Set(recentlyPlayed(history, 12).map((t) => t.id));
  const genres = lateGenres(library, lately);
  return library
    .filter((t) => !playedIds.has(t.id) && t.playPreference !== "do-not")
    .map((t) => {
      let score = artists.get(t.artist.trim().toLowerCase()) ?? 0;
      for (const tag of new Set((t.tags ?? []).map((x) => x.trim().toLowerCase()))) score += tags.get(tag) ?? 0;
      // Songs in the genres played lately: a person's own genre counts in full, a source's by how sure it is.
      for (const g of genresOfTrack(t)) score += GENRE_AFFINITY_WEIGHT * Math.min(1, (genres.get(g.genre) ?? 0) / 3) * g.confidence;
      return { t, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.t.addedAt - a.t.addedAt)
    .slice(0, limit)
    .map((x) => x.t);
}

export type HomeChip = "all" | "music" | "mixes" | Mood;

export const HOME_CHIPS: readonly { id: HomeChip; label: string }[] = [
  { id: "all", label: "All" },
  { id: "music", label: "Music" },
  { id: "mixes", label: "Mixes" },
  { id: "energize", label: "Energize" },
  { id: "chill", label: "Chill" },
  { id: "workout", label: "Workout" },
  { id: "party", label: "Party" },
];

/**
 * What each chip shows: All is everything; Music is the song rows without the mixes; Mixes is the mixes and playlists
 * without the song rows; a mood keeps both but narrows the mixes to that mood and the song rows to its songs.
 */
export function chipView(chip: HomeChip): { showMixes: boolean; showMusic: boolean; mood: Mood | null } {
  if (chip === "all") return { showMixes: true, showMusic: true, mood: null };
  if (chip === "music") return { showMixes: false, showMusic: true, mood: null };
  if (chip === "mixes") return { showMixes: true, showMusic: false, mood: null };
  return { showMixes: true, showMusic: true, mood: chip };
}

/** Playlists for the Playlists page: every playlist (Spooky Music too, which is no longer pinned) newest first. Does not reorder its input. */
export function newestFirst(playlists: readonly Playlist[]): Playlist[] {
  return [...playlists].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * A number in [0, 1) that depends only on `seed` and `text` (FNV-1a over the text, started from the seed, then mixed so near seeds and near ids land far apart): the
 * same pair always gives the same number, and one playlist's number never depends on which other playlists there are.
 */
export function seededRank(seed: number, text: string): number {
  let h = (seed ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * The quick-access playlists on Home: every playlist (Spooky Music too, which is no longer pinned to the top) in an order that depends only on `seed`, the first `limit` of
 * them. Each playlist is ranked by seededRank(seed, id), so adding, removing or renaming a playlist never moves the others relative to each other: Home picks a new seed each time
 * it is arrived at, so the grid is different every visit, and it stays put (a new playlist just slots in) while the person is on the page. Does not reorder its input.
 */
export function shuffledPlaylists(playlists: readonly Playlist[], seed: number, limit: number): Playlist[] {
  const ranked = playlists.map((p) => ({ p, rank: seededRank(seed, p.id) }));
  ranked.sort((a, b) => a.rank - b.rank || (a.p.id < b.p.id ? -1 : a.p.id > b.p.id ? 1 : 0));
  return ranked.slice(0, Math.max(0, limit)).map((r) => r.p);
}
