/**
 * Choosing the tracks for a curated playlist, entirely on local data: which library tracks fit a CurationSpec, how well, and
 * how many of them make the length asked for. No model is involved here; this is filtering and arithmetic, so the same
 * library and the same request always give the same candidates (a `seed` only breaks near-ties, for "Regenerate").
 *
 * A track is a candidate only if it matches what the request insists on: the genre (or subgenre) when one was named, the
 * era when one was named (a track with a known year outside it is out; an unknown year is allowed, with a lower score and
 * counted so the preview can say so), and a tempo window when one was named. Moods and an occasion's tempo are preferences,
 * not requirements. When there are too few candidates the answer is a shortfall with what relaxing each condition would
 * add: the playlist is never padded with tracks of the wrong genre.
 *
 * Each song is picked once, in one version. Songs a DJ already put in playlists rank higher (lib/curate/vibe.ts). A request that names artists (or a playlist to
 * sound like) takes some of their songs and fills the rest with songs that share their sound and sit beside them in playlists.
 */
import { GENRES } from "@/lib/genres";
import { genresOfTrack } from "@/lib/genreLibrary";
import { bestTempoRatio } from "@/lib/tempoRatio";
import { aliasKey } from "@/lib/genres";
import { artistKeyOf, buildVibeIndex, creditsArtist, isPartOnly, similarity, songKeyOf, soundOf, versionRank, type VibeIndex } from "@/lib/curate/vibe";
import type { PlaylistSignal } from "@/lib/curate/mentions";
import { feelTempo } from "@/lib/songTempoKey";
import { eligibleTracks, explicitStatusOf, isHolidayTrack, marksSongAsHoliday, type EligibleResult } from "@/lib/curate/eligibility";
import { DEFAULT_TARGET_MINUTES, type CurationSpec } from "@/lib/curate/spec";
import { PROFILES, type EventProfile } from "@/lib/curate/profiles";
import { moodEnergyTarget, proxyEnergy } from "@/lib/curate/moodEnergy";
import type { Track } from "@/types/music";

/** A track below this combined score is not a match. */
export const MIN_MATCH_SCORE = 0.3;
const MAX_CANDIDATES = 300;
/** A shortfall is reported when the matching tracks cover less than this share of the length asked for. */
export const SHORTFALL_RATIO = 0.9;

/** How much being picked for a playlist, and sitting beside the other good matches there, add to a song's score. */
const CURATED_BONUS = 0.25;
const BESIDE_BONUS = 0.15;
/** How many of the best matches the "beside" bonus is measured against. */
const CORE_SIZE = 40;
/** The named artists' (or playlist's) own share of the songs, when others are wanted too. */
const ARTIST_SHARE = 0.4;
const PLAYLIST_SHARE = 0.5;
/** How much the request's own mood, occasion or tempo counts among the similar songs. */
const REQUEST_WEIGHT = 0.6;
/** A typical song, for guessing how many fill the length. */
const TYPICAL_SONG_SEC = 200;

const WEIGHTS = { genre: 0.5, mood: 0.2, era: 0.15, bpm: 0.15, energy: 0.2 } as const;
/** How far (0-1) a song's rough energy may be from what the request's moods ask for before it counts as no fit at all. */
const ENERGY_FIT_SPAN = 0.5;

export interface TrackFacts {
  bpm: number | null;
}

export interface ScoredTrack {
  track: Track;
  score: number;
  bpm: number | null;
  yearUnknown: boolean;
}

/** Whether the request is for Halloween music (so Halloween tracks may be used). A request for "holiday" music in general is not: Halloween stays in Spooky Music. */
export function wantsHalloween(spec: CurationSpec): boolean {
  return spec.subgenres.includes("Halloween");
}

export function profileOf(spec: CurationSpec): EventProfile | null {
  return spec.profile ? PROFILES[spec.profile] : null;
}

/** Whether `bpm` is in the window, counting a half or double tempo as in it (a 70 BPM song feels like 140). */
function bpmFit(bpm: number, range: { min: number; max: number }): number {
  const candidates = [bpm, bpm * 2, bpm / 2];
  if (candidates.some((b) => b >= range.min && b <= range.max)) return 1;
  const edge = bpm < range.min ? range.min : range.max;
  const off = Math.abs(bestTempoRatio(bpm, edge) - 1);
  return off <= 0.08 ? 0.5 : off <= 0.2 ? 0.2 : 0;
}

/**
 * How well a track's genres fit what the spec names, 0 (not at all) to 1. A genre named on its own takes in the whole genre; a
 * subgenre named narrows its parent: "hip hop" with "trap" wants trap, not every Hip-Hop track (a model's reading of "trap
 * bangers" names both levels). A parent genre with none of its subgenres named stays wide. Search uses the same rule.
 */
export function genreFit(track: Pick<Track, "genreTags" | "genre" | "subgenres">, spec: CurationSpec): number {
  let best = 0;
  for (const g of genresOfTrack(track)) {
    const subMatches = g.subgenres.filter((s) => spec.subgenres.includes(s.subgenre));
    const narrowed = GENRES.find((x) => x.label === g.genre)?.subgenres.some((s) => spec.subgenres.includes(s.label)) ?? false;
    const wanted = subMatches.length > 0 || (spec.genres.includes(g.genre) && !narrowed);
    if (!wanted) continue;
    best = Math.max(best, Math.min(1, g.confidence + (subMatches.length > 0 ? 0.1 : 0)));
  }
  return best;
}

/** The score of one track for a spec, or null when it fails something the request insists on. */
export function scoreTrack(track: Track, bpm: number | null, spec: CurationSpec, options: { useEnergy?: boolean } = {}): { score: number; yearUnknown: boolean } | null {
  const profile = profileOf(spec);
  const parts: { weight: number; value: number }[] = [];
  let yearUnknown = false;
  // Whether this song's tempo already counted (a tempo the request named, or the occasion's tempo window): the energy fit then leaves the tempo out and goes by genre, so
  // the tempo is not counted twice.
  let tempoScored = false;

  const wantsGenre = spec.genres.length > 0 || spec.subgenres.length > 0;
  if (wantsGenre) {
    const best = genreFit(track, spec);
    if (best === 0) return null;
    parts.push({ weight: WEIGHTS.genre, value: best });
  }

  if (spec.moods.length > 0) {
    const have = track.moods ?? [];
    const value = have.length === 0 ? 0.3 : spec.moods.filter((m) => have.includes(m)).length / spec.moods.length;
    parts.push({ weight: WEIGHTS.mood, value });
  }

  if (spec.eraRange) {
    if (track.year == null) {
      yearUnknown = true;
      parts.push({ weight: WEIGHTS.era, value: 0.35 });
    } else if (track.year >= spec.eraRange.from && track.year <= spec.eraRange.to) {
      parts.push({ weight: WEIGHTS.era, value: 1 });
    } else if (track.year >= spec.eraRange.from - 2 && track.year <= spec.eraRange.to + 2) {
      parts.push({ weight: WEIGHTS.era, value: 0.4 });
    } else {
      return null;
    }
  }

  if (spec.bpmRange) {
    if (bpm == null) parts.push({ weight: WEIGHTS.bpm, value: 0.35 });
    else {
      const fit = bpmFit(bpm, spec.bpmRange);
      if (fit === 0) return null;
      parts.push({ weight: WEIGHTS.bpm, value: fit });
      tempoScored = true;
    }
  } else if (profile?.bpmRange) {
    parts.push({ weight: WEIGHTS.bpm, value: bpm == null ? 0.5 : bpmFit(bpm, profile.bpmRange) });
    if (bpm != null) tempoScored = true;
  }

  // A mood that implies an energy (pump up: high, rainy day: low) prefers songs whose rough energy fits: from the tempo when it is known (and says something, lib/songTempoKey.ts feelTempo), else the genre. A song with neither is
  // neutral, not marked down. (The song-list suggestions turn this off: they have the list's own energy and apply it themselves.)
  const energyTarget = options.useEnergy === false ? null : moodEnergyTarget(spec.moods);
  if (energyTarget != null) {
    const rough = proxyEnergy(tempoScored ? null : feelTempo(bpm, track), genresOfTrack(track)[0]?.genre);
    parts.push({ weight: WEIGHTS.energy, value: rough == null ? 0.5 : Math.max(0, 1 - Math.abs(rough - energyTarget) / ENERGY_FIT_SPAN) });
  }

  if (parts.length === 0) return { score: 0.5 + (track.playPreference === "must" ? 0.05 : 0), yearUnknown };
  const total = parts.reduce((s, p) => s + p.weight, 0);
  const score = parts.reduce((s, p) => s + p.weight * p.value, 0) / total + (track.playPreference === "must" ? 0.05 : 0);
  return score >= MIN_MATCH_SCORE ? { score, yearUnknown } : null;
}

export interface Selection {
  /** The tracks chosen for the length asked for, best match first (not yet in play order). */
  chosen: ScoredTrack[];
  /** Every track that matched, best first. */
  candidates: ScoredTrack[];
  eligible: EligibleResult;
  targetSec: number;
  /** Runtime of all the candidates together. */
  availableSec: number;
  unknownYear: number;
  unknownRating: number;
  /** How many of the chosen songs are by the named artists or from the named playlist. */
  anchored: number;
}

/** Whether holiday songs belong: the request is for them, or most of what it is modelled on is holiday music. */
export function wantsHoliday(spec: CurationSpec, anchors: readonly Track[] = []): boolean {
  if (spec.genres.includes("Holiday") || spec.subgenres.some((s) => s === "Christmas" || s === "Hanukkah" || s === "Other Holidays")) return true;
  return anchors.length > 0 && anchors.filter(isHolidayTrack).length > anchors.length / 2;
}

/** Playlists that hold only holiday music, by name. "Office Holiday Party" mixes in ordinary hits, so "holiday" alone is not enough. */
const HOLIDAY_PLAYLIST = /christmas|xmas|holiday pack/i;

/** What to leave out of a request that is not about the holidays: the files in holiday playlists, and every version of a song that is itself a holiday song. */
function holidayMusic(library: readonly Track[], playlists: readonly PlaylistSignal[]): { files: ReadonlySet<string>; songs: ReadonlySet<string> } {
  const files = new Set(playlists.filter((p) => HOLIDAY_PLAYLIST.test(p.name)).flatMap((p) => p.trackIds));
  const songs = new Set(library.filter((t) => marksSongAsHoliday(t, files.has(t.id))).map(songKeyOf));
  return { files, songs };
}

/** One from each named artist in turn, so the first one named does not take every place. */
function takeTurns(songs: readonly Song[], artists: ReadonlySet<string>): Song[] {
  if (artists.size < 2) return [...songs];
  const queues = [...artists].map((a) => songs.filter((s) => creditsArtist(s.track, new Set([a]))));
  // With a playlist named as well, its songs by anyone else take a turn too.
  queues.push(songs.filter((s) => !creditsArtist(s.track, artists)));
  const out: Song[] = [];
  const seen = new Set<string>();
  for (let i = 0; queues.some((q) => i < q.length); i++) {
    for (const queue of queues) {
      const song = queue[i];
      if (song && !seen.has(song.key)) {
        seen.add(song.key);
        out.push(song);
      }
    }
  }
  return out;
}

/** The library songs a request is modelled on: everything the named artists are on, and everything in the named playlist. */
function anchorTracks(spec: CurationSpec, library: readonly Track[], playlists: readonly PlaylistSignal[]): { tracks: Track[]; artists: ReadonlySet<string>; listKeys: ReadonlySet<string> } {
  const artists = new Set((spec.artists ?? []).map(aliasKey));
  const listIds = new Set(spec.like ? playlists.filter((p) => p.name === spec.like).flatMap((p) => p.trackIds) : []);
  const listKeys = new Set(library.filter((t) => listIds.has(t.id)).map(songKeyOf));
  const tracks = artists.size + listKeys.size > 0 ? library.filter((t) => creditsArtist(t, artists) || listKeys.has(songKeyOf(t))) : [];
  return { tracks, artists, listKeys };
}

interface Song extends ScoredTrack {
  key: string;
}

/** Best first, then anyone past their share of the artist limit: a playlist is not one artist over and over while others fit. */
function spreadArtists(songs: readonly Song[], limit: number): Song[] {
  const count = new Map<string, number>();
  const first: Song[] = [];
  const rest: Song[] = [];
  for (const song of songs) {
    const artist = artistKeyOf(song.track);
    const n = (count.get(artist) ?? 0) + 1;
    count.set(artist, n);
    (artist && n > limit ? rest : first).push(song);
  }
  return [...first, ...rest];
}

/** One scored entry per song: the best-ranked version that passes the request. */
function scoreSongs(tracks: readonly Track[], spec: CurationSpec, bpmOf: (track: Track) => number | null, vibe: VibeIndex): Song[] {
  const versions = new Map<string, Track[]>();
  for (const track of tracks) {
    if (isPartOnly(track.title)) continue;
    const key = songKeyOf(track);
    const group = versions.get(key);
    if (group) group.push(track);
    else versions.set(key, [track]);
  }
  const songs: Song[] = [];
  for (const [key, group] of versions) {
    const ranked = group.length > 1 ? [...group].sort((a, b) => versionRank(b, vibe.pickedFile(b.id)) - versionRank(a, vibe.pickedFile(a.id)) || a.id.localeCompare(b.id)) : group;
    for (const track of ranked) {
      const bpm = bpmOf(track);
      const scored = scoreTrack(track, bpm, spec);
      if (!scored) continue;
      songs.push({ key, track, bpm, score: scored.score, yearUnknown: scored.yearUnknown });
      break;
    }
  }
  return songs;
}

/** A small, repeatable jitter for a track and seed, so near-equal tracks swap places between regenerations but never within one. */
function tieBreak(id: string, seed: number): number {
  if (seed === 0) return 0;
  let h = seed >>> 0;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h ^ id.charCodeAt(i), 16777619) + 0x9e3779b9) >>> 0;
  return (h / 0xffffffff) * 0.08;
}

export function selectTracks(spec: CurationSpec, library: readonly Track[], bpmOf: (track: Track) => number | null, seed = 0, playlists: readonly PlaylistSignal[] = []): Selection {
  const anchors = anchorTracks(spec, library, playlists);
  // "Like Gangsta Xmas" wants its Christmas songs, whatever share of it is tagged as holiday music.
  const holidayWanted = wantsHoliday(spec, anchors.tracks) || /christmas|xmas|holiday/i.test(spec.like ?? "");
  const eligible = eligibleTracks(library, { explicitPolicy: spec.explicitPolicy ?? "any", allowHalloween: wantsHalloween(spec), allowHoliday: holidayWanted });
  const vibe = buildVibeIndex(library, playlists);
  const holiday = holidayWanted ? null : holidayMusic(library, playlists);
  const banned = new Set((spec.excludeArtists ?? []).map(aliasKey));
  // Left out before a version is chosen, so a song whose Christmas edit is excluded is still offered in its ordinary one.
  const usable = eligible.tracks.filter((t) => !creditsArtist(t, banned) && !holiday?.files.has(t.id) && !holiday?.songs.has(songKeyOf(t)));
  const songs = scoreSongs(usable, spec, bpmOf, vibe);
  const byScore = (a: Song, b: Song) => b.score + tieBreak(b.track.id, seed) - (a.score + tieBreak(a.track.id, seed)) || a.track.title.localeCompare(b.track.title);
  const targetSec = (spec.targetLengthMinutes ?? DEFAULT_TARGET_MINUTES) * 60;
  const wantedSongs = Math.ceil(targetSec / TYPICAL_SONG_SEC);
  const perArtist = Math.max(2, Math.ceil(wantedSongs / 8));

  let ordered: Song[];
  let own = new Set<string>();
  if (anchors.tracks.length === 0) {
    const picked = songs.map((s) => ({ ...s, score: s.score + CURATED_BONUS * vibe.curated(s.key) }));
    const core = new Set([...picked].sort(byScore).slice(0, CORE_SIZE).map((s) => s.key));
    const beside = vibe.neighbors(core);
    ordered = spreadArtists(picked.map((s) => ({ ...s, score: s.score + BESIDE_BONUS * beside(s.key) })).sort(byScore), perArtist);
  } else {
    const isOwn = (s: Song) => creditsArtist(s.track, anchors.artists) || anchors.listKeys.has(s.key);
    const wantsGenre = spec.genres.length > 0 || spec.subgenres.length > 0;
    let mine = songs.filter(isOwn);
    // "Sabrina Carpenter and some reggaeton": when nothing of theirs is that genre, the genre is for the other songs.
    if (mine.length === 0 && wantsGenre) mine = scoreSongs(usable, { ...spec, genres: [], subgenres: [] }, bpmOf, vibe).filter(isOwn);
    const theirs = takeTurns(mine.map((s) => ({ ...s, score: s.score + vibe.curated(s.key) })).sort(byScore), anchors.artists);
    own = new Set(theirs.map((s) => s.key));
    let others: Song[] = [];
    if (!spec.artistOnly) {
      // The sound comes from every song of theirs, one version each, whatever else the request narrows.
      const reference = [...new Map(anchors.tracks.filter((t) => !creditsArtist(t, banned)).map((t) => [songKeyOf(t), t])).values()];
      const sound = soundOf(reference, bpmOf);
      const beside = vibe.neighbors(new Set(reference.map(songKeyOf)));
      const similar: Song[] = [];
      for (const s of songs) {
        if (isOwn(s)) continue;
        // A genre the request names is what "similar" means there, however far from the artist's own sound.
        const fit = similarity(s.track, s.bpm, sound, beside(s.key)) ?? (wantsGenre ? 0.2 : null);
        // The mood, occasion or tempo asked for still counts among songs of the right sound (with none asked, every score is the same).
        if (fit != null) similar.push({ ...s, score: fit + REQUEST_WEIGHT * (s.score - 0.5) + CURATED_BONUS * vibe.curated(s.key) });
      }
      others = spreadArtists(similar.sort(byScore), perArtist);
    }
    const share = spec.artists?.length ? ARTIST_SHARE : PLAYLIST_SHARE;
    const quota = spec.artistOnly ? theirs.length : Math.max(3, Math.round(wantedSongs * share));
    // Their share first, then the others until the length is filled, then more of theirs if the others run out.
    ordered = [...theirs.slice(0, quota), ...others, ...theirs.slice(quota)];
  }

  const candidates: ScoredTrack[] = ordered.slice(0, MAX_CANDIDATES).map((s) => ({ track: s.track, score: s.score, bpm: s.bpm, yearUnknown: s.yearUnknown }));
  const chosen: ScoredTrack[] = [];
  let runtime = 0;
  for (const c of candidates) {
    if (runtime >= targetSec) break;
    chosen.push(c);
    runtime += c.track.durationSec || 0;
  }
  const availableSec = candidates.reduce((s, c) => s + (c.track.durationSec || 0), 0);
  return {
    chosen,
    candidates,
    eligible,
    targetSec,
    availableSec,
    unknownYear: chosen.filter((c) => c.yearUnknown).length,
    unknownRating: spec.explicitPolicy === "clean-only" ? chosen.filter((c) => explicitStatusOf(c.track) === "unknown").length : 0,
    anchored: chosen.filter((c) => own.has(songKeyOf(c.track))).length,
  };
}

export interface Relaxation {
  what: "era" | "tempo" | "subgenre" | "mood" | "clean";
  /** How many more matching tracks dropping that condition would give. */
  gain: number;
  text: string;
}

export interface Shortfall {
  have: number;
  haveSec: number;
  wantedSec: number;
  message: string;
  relaxations: Relaxation[];
}

const minutes = (sec: number) => Math.round(sec / 60);

/**
 * Whether the library cannot fill the length asked for, and if so what to say. The message names how many tracks matched and
 * what relaxing each condition of the request would add, so the person can decide: it never suggests padding with other genres.
 */
export function shortfallOf(spec: CurationSpec, library: readonly Track[], bpmOf: (track: Track) => number | null, selection: Selection, playlists: readonly PlaylistSignal[] = []): Shortfall | null {
  if (selection.availableSec >= selection.targetSec * SHORTFALL_RATIO) return null;
  const have = selection.candidates.length;
  const tries: { what: Relaxation["what"]; spec: CurationSpec; applies: boolean; label: string }[] = [
    { what: "era", spec: { ...spec, eraRange: undefined }, applies: !!spec.eraRange, label: "the era" },
    { what: "tempo", spec: { ...spec, bpmRange: undefined }, applies: !!spec.bpmRange, label: "the tempo range" },
    { what: "subgenre", spec: { ...spec, subgenres: [] }, applies: spec.subgenres.length > 0 && spec.genres.length > 0, label: "the subgenre" },
    { what: "mood", spec: { ...spec, moods: [] }, applies: spec.moods.length > 0, label: "the mood" },
    { what: "clean", spec: { ...spec, explicitPolicy: "any" }, applies: spec.explicitPolicy === "clean-only", label: "clean-only" },
  ];
  const relaxations: Relaxation[] = [];
  for (const t of tries) {
    if (!t.applies) continue;
    const gain = selectTracks(t.spec, library, bpmOf, 0, playlists).candidates.length - have;
    if (gain > 0) relaxations.push({ what: t.what, gain, text: `Relaxing ${t.label} would add ${gain} track${gain === 1 ? "" : "s"}.` });
  }
  relaxations.sort((a, b) => b.gain - a.gain);
  const wanted = minutes(selection.targetSec);
  const what = have === 0 ? "No tracks in your library match" : `Only ${have} matching track${have === 1 ? "" : "s"} (${minutes(selection.availableSec)} min of the ${wanted} you asked for)`;
  const hint = relaxations.length > 0 ? ` ${relaxations.map((r) => r.text).join(" ")}` : " Add more music like this to your library.";
  return { have, haveSec: selection.availableSec, wantedSec: selection.targetSec, message: `${what}.${hint}`, relaxations };
}
