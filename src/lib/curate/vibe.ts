/**
 * What goes together, learned from the playlists a DJ has already built: which songs they pick, and which songs they put side by side. Read at request time, so a
 * new playlist counts from the next request. Also the other thing a DJ library needs before anything is picked: one song is many files (clean, dirty, quick hit,
 * remix, acapella), and a playlist wants one of them. Pure.
 */
import { aliasKey } from "@/lib/genres";
import { genresOfTrack } from "@/lib/genreLibrary";
import { titleKey } from "@/lib/djLibrary";
import { splitArtists } from "@/lib/searchResults";
import { bestTempoRatio } from "@/lib/tempoRatio";
import { feelTempo } from "@/lib/songTempoKey";
import type { PlaylistSignal } from "@/lib/curate/mentions";
import type { Track } from "@/types/music";

/** A playlist this long or shorter counts in full; a longer one counts less, in proportion: a 900-song dump says little about what goes together. */
const HAND_BUILT_SIZE = 30;

/** The first artist on a track's credit, as a comparable key; "" when the credit names nobody. */
export function artistKeyOf(track: Pick<Track, "artist">): string {
  return aliasKey(splitArtists(track.artist)[0] ?? "");
}

export function creditsArtist(track: Pick<Track, "artist">, artists: ReadonlySet<string>): boolean {
  return splitArtists(track.artist).some((a) => artists.has(aliasKey(a)));
}

/** One key for every version of a song: the title without its edit labels and mashup partner, with its first artist. */
export function songKeyOf(track: Pick<Track, "title" | "artist">): string {
  const artist = artistKeyOf(track);
  // The keys below keep only Latin letters, which would make every title in another script the same song.
  const bare = track.title.replace(/\(.*?\)|\[.*?\]/g, " ");
  if (/[^\p{Script=Latin}\P{L}]/u.test(bare)) return `${bare.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()}|${artist}`;
  // With nobody credited the file name is often "Artist - Title", so the dash tail is the song and must stay.
  if (!artist) return `|${aliasKey(bare)}`;
  const title = titleKey(track.title.replace(/\s+vs\.?\s+.*$/i, ""));
  return `${title || aliasKey(track.title)}|${artist}`;
}

/** Only the vocal or only the backing: never a playlist pick. An "acapella in/out/starter" edit is the whole song and is fine. */
export function isPartOnly(title: string): boolean {
  // "Instrumental Intro" is an edit of the whole song.
  if (/\binstrumental\b(?![\s-]*(?:intro|outro|in|out|break|starter)\b)/i.test(title)) return true;
  return (title.match(/[([][^()[\]]*[)\]]/g) ?? []).some((group) => {
    if (!/\ba ?cap{1,2}ella\b/i.test(group)) return false;
    if (/\b(loop|tool)\b/i.test(group)) return true;
    // Nothing but the word and the version ("(Acapella Dirty)") is the bare vocal.
    return !/[a-z0-9]/i.test(group.replace(/\b(?:a ?cap{1,2}ella|clean|dirty|explicit|quick hit|short|extended|studio|diy)\b/gi, ""));
  });
}

/** How good a version of a song is to play, higher first: the one a DJ already put in a playlist, then the plainest. */
export function versionRank(track: Pick<Track, "title">, pickedWeight: number): number {
  const title = track.title.toLowerCase();
  let rank = pickedWeight * 10;
  if (/\b(sped up|speed up|slowed|nightcore)\b/.test(title)) rank -= 3;
  if (/\b(remix|rmx|re-?work|bootleg|mashup|blend|vs\.?)\b/.test(title)) rank -= 2;
  if (/\bclean\b/.test(title)) rank += 0.5;
  return rank - title.length / 1000;
}

export interface VibeIndex {
  /** How much a DJ has picked this song, 0 to under 1. */
  curated(key: string): number;
  /** How much this exact file was picked, for choosing between versions. */
  pickedFile(trackId: string): number;
  /** How often each song, and each artist, sits in a playlist beside the seed songs, 0 to 1. */
  neighbors(seeds: ReadonlySet<string>): (key: string) => number;
}

export function buildVibeIndex(library: readonly Track[], playlists: readonly PlaylistSignal[]): VibeIndex {
  const keyById = new Map(library.map((t) => [t.id, songKeyOf(t)]));
  const lists: { weight: number; keys: Set<string> }[] = [];
  const picked = new Map<string, number>();
  const files = new Map<string, number>();
  for (const p of playlists) {
    const keys = new Set<string>();
    for (const id of p.trackIds) {
      const key = keyById.get(id);
      if (key) keys.add(key);
    }
    if (keys.size < 2) continue;
    const weight = Math.min(1, HAND_BUILT_SIZE / keys.size);
    lists.push({ weight, keys });
    for (const key of keys) picked.set(key, (picked.get(key) ?? 0) + weight);
    for (const id of p.trackIds) files.set(id, (files.get(id) ?? 0) + weight);
  }
  const artistOf = (key: string) => key.slice(key.indexOf("|") + 1);
  return {
    curated: (key) => 1 - Math.exp(-(picked.get(key) ?? 0)),
    pickedFile: (id) => files.get(id) ?? 0,
    neighbors(seeds) {
      const seedArtists = new Set([...seeds].map(artistOf).filter(Boolean));
      const songs = new Map<string, number>();
      const artists = new Map<string, number>();
      for (const { weight, keys } of lists) {
        let together = 0;
        for (const key of keys) if (seeds.has(key) || seedArtists.has(artistOf(key))) together++;
        if (together === 0) continue;
        const pull = weight * Math.min(1, together / 2);
        const seen = new Set<string>();
        for (const key of keys) {
          songs.set(key, (songs.get(key) ?? 0) + pull);
          const artist = artistOf(key);
          if (artist && !seen.has(artist)) {
            seen.add(artist);
            artists.set(artist, (artists.get(artist) ?? 0) + pull);
          }
        }
      }
      const maxSong = Math.max(0, ...songs.values());
      const maxArtist = Math.max(0, ...artists.values());
      return (key) => 0.7 * (maxSong ? (songs.get(key) ?? 0) / maxSong : 0) + 0.3 * (maxArtist ? (artists.get(artistOf(key)) ?? 0) / maxArtist : 0);
    },
  };
}

export interface SoundProfile {
  genres: Map<string, number>;
  tempoLow: number | null;
  tempoHigh: number | null;
  year: number | null;
}

const at = (sorted: readonly number[], share: number) => (sorted.length ? sorted[Math.floor((sorted.length - 1) * share)] : null);

/** The sound of a set of songs: their genres by share, the middle of their tempos, and their typical year. */
export function soundOf(tracks: readonly Track[], bpmOf: (track: Track) => number | null): SoundProfile {
  const genres = new Map<string, number>();
  const tempos: number[] = [];
  const years: number[] = [];
  for (const track of tracks) {
    const genre = genresOfTrack(track)[0]?.genre;
    if (genre) genres.set(genre, (genres.get(genre) ?? 0) + 1);
    const bpm = feelTempo(bpmOf(track), track);
    if (bpm != null) tempos.push(bpm);
    if (track.year != null) years.push(track.year);
  }
  const top = Math.max(1, ...genres.values());
  for (const [genre, count] of genres) genres.set(genre, count / top);
  tempos.sort((a, b) => a - b);
  years.sort((a, b) => a - b);
  return { genres, tempoLow: at(tempos, 0.2), tempoHigh: at(tempos, 0.8), year: at(years, 0.5) };
}

/** How well a song fits a sound, 0 to 1, or null when neither its genre nor the playlists connect it. `beside` is VibeIndex.neighbors for the same songs. */
export function similarity(track: Track, bpm: number | null, sound: SoundProfile, beside: number): number | null {
  const genre = genresOfTrack(track)[0]?.genre;
  const share = genre ? (sound.genres.get(genre) ?? 0) : 0;
  if (share < 0.15 && beside < 0.5) return null;
  const tempo = feelTempo(bpm, track);
  let tempoFit = 0.4;
  if (tempo != null && sound.tempoLow != null && sound.tempoHigh != null) {
    const edge = tempo < sound.tempoLow ? sound.tempoLow : tempo > sound.tempoHigh ? sound.tempoHigh : tempo;
    tempoFit = Math.max(0, 1 - Math.abs(bestTempoRatio(tempo, edge) - 1) / 0.2);
  }
  const yearFit = track.year != null && sound.year != null ? Math.max(0, 1 - Math.abs(track.year - sound.year) / 12) : 0.4;
  const score = 0.35 * share + 0.2 * tempoFit + 0.15 * yearFit + 0.3 * beside;
  return score >= 0.35 ? score : null;
}
