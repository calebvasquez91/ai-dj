/**
 * The two sentences under a playlist's name: what it sounds like and who is on it, then how fast it runs and when the songs are from. Written from the songs
 * themselves each time the playlist is shown, so every playlist has one, new ones included, and it stays true as songs come and go. Nothing is stored. Pure.
 */
import { aliasKey } from "@/lib/genres";
import { genresOfTrack } from "@/lib/genreLibrary";
import { splitArtists } from "@/lib/searchResults";
import { chooseTempo, feelTempo, type TempoReadingLike } from "@/lib/songTempoKey";
import { MIN_TEMPO_CONFIDENCE_FOR_TRUST } from "@/lib/tempoRatio";
import { isHalloweenTrack, isHolidayTrack } from "@/lib/curate/eligibility";
import { songKeyOf } from "@/lib/curate/vibe";
import type { Track } from "@/types/music";

export const EMPTY_DESCRIPTION = "Nothing is in this playlist yet. Add songs and a description of its sound will appear here.";

/** Credits that are a record pool or nobody at all, not an artist to name. */
const NOT_AN_ARTIST = new Set(["", "unknown artist", "unknown", "various artists", "bpm supreme"]);

const listOf = (names: readonly string[]) => (names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** Values counted, most common first; ties keep the order they were first met. */
function ranked(values: readonly string[]): { value: string; count: number }[] {
  const counts = new Map<string, { value: string; count: number }>();
  for (const value of values) {
    const key = aliasKey(value) || value;
    const entry = counts.get(key);
    if (entry) entry.count++;
    else counts.set(key, { value, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count);
}

/** The genres in words, or null when too few songs are tagged to say. */
function soundPhrase(songs: readonly Track[]): string | null {
  const tags = songs.map((t) => genresOfTrack(t)[0]).filter((g) => g != null && g.genre !== "Holiday");
  const genres = ranked(tags.map((g) => g.genre));
  // Mostly untagged: naming a genre would describe the few songs that have one.
  if (tags.length < songs.length * 0.3 || genres.length === 0) return null;
  const share = (count: number) => count / tags.length;
  if (share(genres[0].count) >= 0.7) {
    const sub = ranked(tags.filter((g) => g.genre === genres[0].value).flatMap((g) => g.subgenres.slice(0, 1).map((s) => s.subgenre)))[0];
    return sub && sub.value !== genres[0].value && sub.count >= genres[0].count * 0.4 ? `Mostly ${genres[0].value}, heavy on ${sub.value}` : `Mostly ${genres[0].value}`;
  }
  if (genres.length === 2 || share(genres[0].count + genres[1].count) >= 0.75) return `${genres[0].value} and ${genres[1].value}`;
  return `A mix of ${listOf(genres.slice(0, 3).map((g) => g.value))}`;
}

function artistPhrase(songs: readonly Track[]): string {
  const artists = ranked(songs.map((t) => splitArtists(t.artist)[0] ?? "").filter((a) => !NOT_AN_ARTIST.has(a.toLowerCase()) && !/[()[\]]/.test(a)));
  if (artists.length === 0) return "";
  if (songs.length >= 4 && artists[0].count >= songs.length * 0.35) {
    const others = artists.slice(1, 3).map((a) => a.value);
    return `, built around ${artists[0].value}${others.length ? ` with ${listOf(others)}` : ""}`;
  }
  return `, with ${listOf(artists.slice(0, 3).map((a) => a.value))}`;
}

function tempoPhrase(songs: readonly Track[], bpmOf: (track: Track) => number | null): string | null {
  const tempos = songs
    .map((t) => bpmOf(t))
    .filter((bpm): bpm is number => bpm != null && bpm > 0)
    // A count that fast is a half-time song to the ear.
    .map((bpm) => (bpm >= 150 ? bpm / 2 : bpm))
    .sort((a, b) => a - b);
  if (tempos.length === 0 || tempos.length < songs.length * 0.3) return null;
  const at = (share: number) => Math.round(tempos[Math.floor((tempos.length - 1) * share)] / 5) * 5;
  const [low, middle, high] = [at(0.15), at(0.5), at(0.85)];
  if (high - low >= 35) return `The pace moves around, from about ${low} to ${high} BPM`;
  if (middle < 90) return `The pace is laid-back, around ${middle} BPM`;
  if (middle < 105) return `It rides an easy mid-tempo groove around ${middle} BPM`;
  if (middle < 118) return `It keeps a steady, danceable pace around ${middle} BPM`;
  if (middle < 130) return `It is made for the dance floor at around ${middle} BPM`;
  return `It runs fast and high-energy at around ${middle} BPM`;
}

function eraPhrase(songs: readonly Track[]): string | null {
  const decades = songs
    .map((t) => t.year)
    .filter((y): y is number => y != null && y > 1900)
    .map((y) => Math.floor(y / 10) * 10)
    .sort((a, b) => a - b);
  if (decades.length === 0 || decades.length < songs.length * 0.3) return null;
  const top = ranked(decades.map(String))[0];
  if (top.count >= decades.length * 0.7) return `mostly from the ${top.value}s`;
  const from = decades[Math.floor((decades.length - 1) * 0.1)];
  const to = decades[Math.floor((decades.length - 1) * 0.9)];
  return from === to ? `mostly from the ${from}s` : `with songs from the ${from}s to the ${to}s`;
}

/** One entry per song, the version that knows the most about it: a tagged original must not give way to an untagged edit of it. */
function onePerSong(tracks: readonly Track[], bpmOf: (track: Track) => number | null): Track[] {
  const known = (t: Track) => (genresOfTrack(t).length > 0 ? 4 : 0) + (t.year != null ? 2 : 0) + (bpmOf(t) != null ? 1 : 0);
  const songs = new Map<string, Track>();
  for (const track of tracks) {
    const key = songKeyOf(track);
    const kept = songs.get(key);
    if (!kept || known(track) > known(kept)) songs.set(key, track);
  }
  return [...songs.values()];
}

/** A song's tempo, only when it can be quoted: set by hand, on the file's tag, or measured with confidence. A weak measurement is often a placeholder 120. */
export function describedTempo(track: Track, reading?: TempoReadingLike & { measured?: TempoReadingLike }): number | null {
  const measured = reading?.measured ?? reading;
  const trusted = measured && !measured.fallback && measured.bpmConfidence >= MIN_TEMPO_CONFIDENCE_FOR_TRUST ? measured.bpm : null;
  // A slow number only the tag says may be a fast song counted at half speed; the measurement, when it agrees, settles it.
  return feelTempo(chooseTempo(measured ?? null, track)?.bpm ?? trusted, track, measured);
}

/** Two sentences about a playlist. `bpmOf` is a song's tempo (describedTempo), or null. */
export function describePlaylist(tracks: readonly Track[], bpmOf: (track: Track) => number | null, theme?: string): string {
  if (tracks.length === 0) return EMPTY_DESCRIPTION;
  // One entry per song: five edits of one hit should not make its artist the headline.
  const songs = onePerSong(tracks, bpmOf);
  const most = (is: (t: Track) => boolean) => songs.filter(is).length > songs.length / 2;
  const occasion = theme === "spooky" || most(isHalloweenTrack) ? "Halloween" : most(isHolidayTrack) ? "holiday" : null;

  const sound = soundPhrase(songs);
  // Genre names keep their capitals after the colon.
  const opening = !occasion ? (sound ?? "A mix of songs") : sound ? `A ${occasion} set: ${sound.replace(/^(Mostly|A mix)/, (word) => word.toLowerCase())}` : `A ${occasion} set`;
  const first = `${opening}${artistPhrase(songs)}.`;

  const tempo = tempoPhrase(songs, bpmOf);
  const era = eraPhrase(songs);
  const second = tempo ? `${tempo}${era ? `, ${era}` : ""}.` : era ? `The songs are ${era.replace(/^with songs /, "")}.` : `${tracks.length === 1 ? "There is one song" : `There are ${tracks.length} songs`} to play through.`;
  return `${first} ${second}`;
}
