// Seed radio: from one song, a queue of songs from the library that go with it, kept topped up as it plays. A candidate is scored on what it
// shares with the seed (genre and subgenre, mood, tempo, key, energy), with a boost for the same artist and for artists Last.fm says are similar.
// The picks are ordered along an energy arc with the app's own planner (lib/curate/energyArc.ts) for the occasion the seed suggests (lib/curate/
// profiles.ts), and shaped so no song repeats and no artist plays more than twice in a row. Only songs the rules allow are used at all (Do-Not-Play,
// the explicit policy and Halloween music, via lib/curate/eligibility.ts). With too few good matches it says so (the page then offers Discover
// suggestions, which are metadata only) instead of padding the queue with weak ones. Pure; behind SEED_RADIO_ENABLED.
import { eligibleTracks } from "@/lib/curate/eligibility";
import { estimateEnergies, orderByEnergyArc } from "@/lib/curate/energyArc";
import { GENRE_TRANSITIONS_ENABLED } from "@/lib/featureFlags";
import { GENRE_FLOW_WEIGHT } from "@/lib/genreTransitions";
import { PROFILES, type ProfileId } from "@/lib/curate/profiles";
import type { ExplicitPolicy } from "@/lib/curate/spec";
import { genresOfTrack } from "@/lib/genreLibrary";
import { splitArtists } from "@/lib/searchResults";
import { camelotCompatibility } from "@/lib/mix-engine";
import { feelTempo } from "@/lib/songTempoKey";
import { bestTempoRatio } from "@/lib/tempoRatio";
import type { Track } from "@/types/music";

/** The radio keeps at least this many songs queued behind the one playing. */
export const RADIO_MIN_AHEAD = 10;
/** How many songs it adds at a time. */
export const RADIO_BATCH = 15;
/** Fewer good matches than this and the radio says there are not enough. */
export const RADIO_MIN_MATCHES = 8;
/** A candidate scoring below this is not a match. */
export const RADIO_MIN_SCORE = 0.4;
/** Up to this many of the seed artist's own songs are sure of a place near the front of each batch. */
export const RADIO_OWN_ARTIST = 3;
/** No artist plays more than this many songs in a row. */
export const RADIO_MAX_ARTIST_RUN = 2;

/** What is known about a song besides its tags: from its analysis, when it has one. */
export interface RadioFacts {
  bpm: number | null;
  camelot: string | null;
  /** Mean waveform level 0-1, or null. */
  energy: number | null;
}

export interface RadioOptions {
  explicitPolicy?: ExplicitPolicy;
  factsOf: (track: Track) => RadioFacts;
  /** Artists Last.fm calls similar to the seed's (matched by name, ignoring case). */
  similarArtists?: readonly string[];
  /** Song ids never to pick (already played or queued). */
  exclude?: ReadonlySet<string>;
  /** True when this device has genre-aware transitions switched on: the batch then also clusters same-genre songs. Honoured only while GENRE_TRANSITIONS_ENABLED is on. */
  genreFlow?: boolean;
}

// Letters and numbers of every script count, so titles that are not in the Latin alphabet stay distinct.
const norm = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
const artistKey = (t: Pick<Track, "artist">) => norm(t.artist);

// A batch asks for each song's artists and key several times over the whole library, so both are worked out once per song object.
type Identity = { names: string[]; key: string };
const identityCache = new WeakMap<Pick<Track, "title" | "artist">, Identity>();

function identity(track: Pick<Track, "title" | "artist">): Identity {
  let found = identityCache.get(track);
  if (!found) {
    const names = splitArtists(track.artist).map(norm).filter(Boolean);
    // Bracketed text is a version label ("Clean", "Quick Hit") unless it numbers a part.
    const bare = track.title.replace(/\([^)]*\)|\[[^\]]*\]/g, (label) => (/\b(part|pt)\b/i.test(label) ? label : " "));
    identityCache.set(track, (found = { names, key: `${names[0] ?? ""}|${norm(bare) || norm(track.title)}` }));
  }
  return found;
}

const artistNames = (t: Pick<Track, "title" | "artist">) => identity(t).names;

/** One song whatever the version: "12 to 12 (Clean)" and "12 to 12 (Quick Hit Clean)" by the same lead artist are the same song. */
export function songKey(track: Pick<Track, "title" | "artist">): string {
  return identity(track).key;
}

/** Whether the two songs share a credited artist. */
function sharesArtist(a: Pick<Track, "title" | "artist">, b: Pick<Track, "title" | "artist">): boolean {
  const names = new Set(artistNames(a));
  return artistNames(b).some((name) => names.has(name));
}

const CHRISTMAS = /christmas|xmas/i;

type GenreSets = { genres: Set<string>; subgenres: Set<string>; best: string | null };
// Resolving a song's genre tags means parsing them, and a top-up scores the whole library, so each song's sets are worked out once (a song
// object is replaced, never changed, when its genre does, so the cache cannot go stale).
const genreSetsCache = new WeakMap<Track, GenreSets>();

function genreSets(track: Track): GenreSets {
  const cached = genreSetsCache.get(track);
  if (cached) return cached;
  const resolved = genresOfTrack(track);
  const genres = new Set(resolved.map((g) => g.genre));
  const subgenres = new Set([...resolved.flatMap((g) => g.subgenres.map((s) => s.subgenre)), ...(track.subgenres ?? [])]);
  const sets = { genres, subgenres, best: resolved[0]?.genre ?? track.genre ?? null };
  genreSetsCache.set(track, sets);
  return sets;
}

/** 0-1: how well `candidate` goes with `seed`. Unknown facts count for little, not against. */
export function radioScore(seed: Track, seedFacts: RadioFacts, candidate: Track, candidateFacts: RadioFacts, similar: ReadonlySet<string>): number {
  const a = genreSets(seed);
  const b = genreSets(candidate);
  let genre = 0;
  if (a.best && a.best === b.best) genre = 1;
  else if ([...a.genres].some((g) => b.genres.has(g))) genre = 0.7;
  const subgenre = [...a.subgenres].some((s) => b.subgenres.has(s)) ? 1 : 0;
  const genreScore = genre * (subgenre ? 1 : 0.85);

  const seedMoods = new Set(seed.moods ?? []);
  const mood = seedMoods.size === 0 || (candidate.moods ?? []).length === 0 ? 0.4 : (candidate.moods ?? []).some((m) => seedMoods.has(m)) ? 1 : 0;

  let tempo = 0.4;
  if (seedFacts.bpm && candidateFacts.bpm) {
    const off = Math.abs(bestTempoRatio(seedFacts.bpm, candidateFacts.bpm) - 1);
    tempo = off <= 0.06 ? 1 : off >= 0.2 ? 0 : 1 - (off - 0.06) / 0.14;
  }

  const key = seedFacts.camelot && candidateFacts.camelot ? [0, 0.6, 1][camelotCompatibility(seedFacts.camelot, candidateFacts.camelot)] : 0.3;

  const energy = seedFacts.energy != null && candidateFacts.energy != null ? 1 - Math.min(1, Math.abs(seedFacts.energy - candidateFacts.energy) * 2) : 0.5;

  const sameArtist = sharesArtist(seed, candidate);
  const similarArtist = !sameArtist && artistNames(candidate).some((name) => similar.has(name));
  const base = 0.4 * genreScore + 0.15 * mood + 0.2 * tempo + 0.1 * key + 0.15 * energy;
  return Math.min(1, base + (sameArtist ? 0.15 : 0) + (similarArtist ? 0.1 : 0));
}

// Which songs a radio may use depends only on the library and the explicit policy, and working it out means checking every song for Halloween
// music, so it is kept per library array (the store replaces the array when songs change) and policy.
const eligibleCache = new WeakMap<readonly Track[], Map<ExplicitPolicy, Track[]>>();

function eligibleCached(library: readonly Track[], policy: ExplicitPolicy): Track[] {
  let byPolicy = eligibleCache.get(library);
  if (!byPolicy) eligibleCache.set(library, (byPolicy = new Map()));
  let tracks = byPolicy.get(policy);
  if (!tracks) byPolicy.set(policy, (tracks = eligibleTracks(library, { explicitPolicy: policy, allowHalloween: false }).tracks));
  return tracks;
}

export interface RadioCandidate {
  track: Track;
  score: number;
}

/** Every allowed song that matches the seed well enough, best first. The seed itself is never a candidate. */
export function radioCandidates(seed: Track, library: readonly Track[], options: RadioOptions): RadioCandidate[] {
  const tracks = eligibleCached(library, options.explicitPolicy ?? "any");
  const similar = new Set((options.similarArtists ?? []).map(norm));
  const seedFacts = options.factsOf(seed);
  const seedGenres = genreSets(seed).genres;
  // Songs already had, in any version: the seed, and everything played or queued.
  const had = new Set([songKey(seed), ...(options.exclude ? library.filter((t) => options.exclude!.has(t.id)).map(songKey) : [])]);
  // A holiday seed need not say Christmas in its title to belong with the songs that do.
  const christmasSeed = CHRISTMAS.test(seed.title) || seedGenres.has("Holiday");
  const out: RadioCandidate[] = [];
  for (const track of tracks) {
    if (track.id === seed.id || options.exclude?.has(track.id) || had.has(songKey(track))) continue;
    if (!christmasSeed && CHRISTMAS.test(track.title)) continue;
    const sameArtist = sharesArtist(seed, track);
    const related = sameArtist || artistNames(track).some((name) => similar.has(name));
    // When the seed's genre is known, tempo and energy alone never let another genre in.
    const genres = [...genreSets(track).genres];
    const shared = genres.some((g) => seedGenres.has(g));
    if (!related && seedGenres.size > 0 && !shared) continue;
    // The same artist needs no minimum score (a song with little known about it still belongs), unless its genre is clearly another one.
    const keptForArtist = sameArtist && (shared || genres.length === 0 || seedGenres.size === 0);
    const score = radioScore(seed, seedFacts, track, options.factsOf(track), similar);
    if (keptForArtist || score >= RADIO_MIN_SCORE) out.push({ track, score });
  }
  out.sort((x, y) => y.score - x.score || x.track.title.localeCompare(y.track.title));
  // One version of each song, the best scoring one.
  const taken = new Set<string>();
  return out.filter(({ track }) => {
    const key = songKey(track);
    if (taken.has(key)) return false;
    taken.add(key);
    return true;
  });
}

/** The occasion the seed suggests, from how energetic it is: lively songs get a party's arc, mellow ones a chill one, the rest an open one. */
export function radioProfile(seedEnergy: number | null): ProfileId {
  if (seedEnergy == null) return "open";
  return seedEnergy >= 0.65 ? "party" : seedEnergy <= 0.35 ? "chill" : "open";
}

/**
 * Puts the songs in an order where no artist plays more than `maxRun` times in a row, counting the artists already at the end of the queue
 * (`tail`, newest last). A song that would break the rule is held back and used as soon as another artist has played; one that never fits is
 * left out rather than breaking the rule.
 */
export function enforceArtistSpacing<T extends { artist: string }>(items: readonly T[], tail: readonly { artist: string }[] = [], maxRun = RADIO_MAX_ARTIST_RUN): T[] {
  const out: T[] = [];
  // Every artist a credit names counts, so "X" and "X ft Y" are one run; a credit that names nobody is compared whole.
  const namesOf = (item: { artist: string }) => {
    const names = splitArtists(item.artist).map(norm).filter(Boolean);
    return names.length > 0 ? names : [artistKey(item)];
  };
  const recent = tail.map(namesOf);
  const pending = [...items];
  const runWith = (name: string) => {
    let run = 0;
    for (let i = recent.length - 1; i >= 0 && recent[i].includes(name); i--) run++;
    return run;
  };
  while (pending.length > 0) {
    const index = pending.findIndex((item) => namesOf(item).every((name) => runWith(name) < maxRun));
    if (index === -1) break; // everything left would break the rule
    const [item] = pending.splice(index, 1);
    out.push(item);
    recent.push(namesOf(item));
  }
  return out;
}

export interface RadioBatch {
  /** The songs to queue, in play order. */
  tracks: Track[];
  /** False when fewer than RADIO_MIN_MATCHES songs matched well: the page then offers Discover suggestions instead of padding the queue. */
  enough: boolean;
  profile: ProfileId;
}

/** The energy of each of these songs, by id, for the arc. A slow tempo only a file's tag says is no sign of a quiet song (lib/songTempoKey.ts feelTempo). */
export function radioEnergies(tracks: readonly Track[], factsOf: (track: Track) => RadioFacts): Map<string, number> {
  return estimateEnergies(
    tracks.map((track) => {
      const facts = factsOf(track);
      return { id: track.id, loudness: facts.energy, bpm: feelTempo(facts.bpm, track), genre: genresOfTrack(track)[0]?.genre };
    }),
  );
}

/** The next songs for a radio: the best matches that are not excluded, ordered along the occasion's energy arc and spaced by artist. */
export function nextRadioBatch(seed: Track, library: readonly Track[], options: RadioOptions, tail: readonly { artist: string }[] = [], count = RADIO_BATCH): RadioBatch {
  const candidates = radioCandidates(seed, library, options);
  const seedFacts = options.factsOf(seed);
  const profile = radioProfile(seedFacts.energy);
  // Plan over more than will be used, so the artist rule can drop a few without leaving the batch short.
  const pool = candidates.slice(0, count * 3);
  const energies = radioEnergies(pool.map((c) => c.track), options.factsOf);
  const ordered = orderByEnergyArc(
    pool.map((c) => ({ id: c.track.id, energy: energies.get(c.track.id) ?? 0.5, bpm: options.factsOf(c.track).bpm, genre: genresOfTrack(c.track)[0]?.genre })),
    PROFILES[profile].energyArc,
    0,
    GENRE_TRANSITIONS_ENABLED && options.genreFlow ? GENRE_FLOW_WEIGHT : 0,
  );
  const byId = new Map(pool.map((c) => [c.track.id, c.track]));
  // The arc alone can leave the seed's own artist out among many equal matches, so their best songs take every third place from the second.
  const own = candidates.filter((c) => sharesArtist(seed, c.track)).slice(0, RADIO_OWN_ARTIST).map((c) => c.track);
  const ownIds = new Set(own.map((t) => t.id));
  const mixed = ordered.map((o) => byId.get(o.id)!).filter((t) => !ownIds.has(t.id));
  own.forEach((t, i) => mixed.splice(Math.min(mixed.length, 1 + i * 3), 0, t));
  const spaced = enforceArtistSpacing(mixed, tail);
  return { tracks: spaced.slice(0, count), enough: candidates.length >= RADIO_MIN_MATCHES, profile };
}

/** The radio's first queue: the seed is the current song, and these follow it. */
export function buildRadioQueue(seed: Track, library: readonly Track[], options: RadioOptions): RadioBatch {
  return nextRadioBatch(seed, library, { ...options, exclude: new Set([...(options.exclude ?? []), seed.id]) }, [seed]);
}

/** True when the queue behind the playing song has run below the minimum and the radio should add more. */
export function radioNeedsMore(queueLength: number): boolean {
  return queueLength < RADIO_MIN_AHEAD;
}

/** Whether a play is one song on its own, from nowhere: not a playlist, not a list of songs. */
export function isLoneSongPlay(tracks: readonly unknown[], sourcePlaylistId: string | null | undefined): boolean {
  return tracks.length === 1 && !sourcePlaylistId;
}
