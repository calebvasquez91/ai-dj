/**
 * Which tracks a curated playlist may use at all, decided in one place before anything is scored:
 *  - Do-Not-Play tracks are never used (the same rule Shuffle Play applies).
 *  - Under a clean-only request, a track marked explicit is never used. Whether a track is explicit comes from its file's
 *    advisory tag, or from the person's own tag ("explicit" or "clean" on the track, which wins). A track with no mark at all
 *    is unknown: it can be used, and the preview says how many unknowns it holds, because nothing here can listen to the words.
 *  - Halloween music stays in Spooky Music: a track tagged halloween/spooky/horror/dark/eerie, or whose genre is
 *    Holiday > Halloween, is not offered to any other playlist, unless the request itself is for Halloween.
 *  - Christmas and other holiday songs are left out of a request that is not about them, when the caller says so.
 * A title that says "Dirty" or "Clean" rates a track that neither the person nor the file rated.
 * Pure. (The FX rule, that Halloween sounds only play in Spooky Music, is lib/autoFx and friends and is not touched here.)
 */
import { hasSpookyTrackTag } from "@/lib/spookyTags";
import { genresOfTrack } from "@/lib/genreLibrary";
import type { Track } from "@/types/music";
import type { ExplicitPolicy } from "@/lib/curate/spec";

export type ExplicitStatus = "explicit" | "clean" | "unknown";

/** A track's content rating: the person's own tag first, then the file's advisory. */
export function explicitStatusOf(track: Pick<Track, "tags" | "explicit"> & { title?: string }): ExplicitStatus {
  const tags = (track.tags ?? []).map((t) => t.trim().toLowerCase());
  if (tags.includes("explicit")) return "explicit";
  if (tags.includes("clean")) return "clean";
  if (track.explicit) return track.explicit;
  const labels = ratingLabels(track.title ?? "");
  if (labels.length === 0) return "unknown";
  return labels.every((l) => l === "clean") ? "clean" : "explicit";
}

/** "Clean", "Dirty" or "Explicit" used as a version label inside brackets: "(Clean)", "(Quick Hit Dirty)", "(Clean Short Edit)", not "(Clean Bandit Remix)". */
function ratingLabels(title: string): string[] {
  const label = /\b(dirty|explicit|clean)\b(?=[\s-]*(?:[)\]]|(?:short|radio|extended|a ?cap{1,2}ella|re-?work|edit|version|intro|outro|mix)\b))/gi;
  return [...title.matchAll(label)].filter((m) => /[([][^)\]]*$/.test(title.slice(0, m.index))).map((m) => m[1].toLowerCase());
}

const HOLIDAY_TITLE = /\b(christmas(time)?|xmas|jingle|mistletoe|sleigh|snowman|navidad|big santa|santa (claus|baby|tell)|reindeer|rudolph|grinch|frosty the|holly jolly|drummer boy|winter wonderland|let it snow|joy to the world|deck the halls|silent night)\b/i;
/** Bracketed labels that say a file is somebody's edit of a song, and ones that only say which version it is. */
const EDIT_LABEL = /\b(edit|remix|rmx|re-?work|re-?drum|re-?fix|mash-?up|blend|transition|flip|bootleg|boot|slam|tool|break|starter|acapella|mix|hype|loop|segue|dj)\b/i;
const VERSION_LABEL = /\b(clean|dirty|explicit|quick hit|intro|outro|short|extended|radio)\b/i;

/** A Christmas or other holiday song (Halloween has its own rule), by genre or by a title that leaves no doubt. */
export function isHolidayTrack(track: Pick<Track, "title" | "genreTags" | "genre" | "subgenres">): boolean {
  if (HOLIDAY_TITLE.test(track.title)) return true;
  const genre = genresOfTrack(track)[0];
  return genre?.genre === "Holiday" && !genre.subgenres.some((s) => s.subgenre === "Halloween");
}

/**
 * Whether this file shows that the SONG is a holiday song, so that its other versions are left out too. A Christmas edit or mashup of an ordinary hit says nothing
 * about the hit: only the song's own title counts (brackets that label an edit or version aside), or, for a file that nobody re-worked, its genre or its place in a
 * holiday playlist (`listed`).
 */
export function marksSongAsHoliday(track: Pick<Track, "title" | "artist" | "genreTags" | "genre" | "subgenres">, listed: boolean): boolean {
  if (/\svs\.?\s/i.test(track.title) || /\svs\.?\s/i.test(track.artist)) return false;
  const groups: string[] = track.title.match(/\([^()]*\)|\[[^\]]*\]/g) ?? [];
  const own = groups.filter((g) => EDIT_LABEL.test(g) || VERSION_LABEL.test(g)).reduce((title, g) => title.replace(g, " "), track.title);
  if (HOLIDAY_TITLE.test(own)) return true;
  return !groups.some((g) => EDIT_LABEL.test(g)) && (listed || isHolidayTrack(track));
}

/** Halloween music: tagged for Spooky Music, or Holiday > Halloween by genre. */
export function isHalloweenTrack(track: Pick<Track, "tags" | "genreTags" | "genre" | "subgenres">): boolean {
  if (hasSpookyTrackTag(track.tags)) return true;
  return genresOfTrack(track).some((g) => g.genre === "Holiday" && g.subgenres.some((s) => s.subgenre === "Halloween"));
}

export interface Eligibility {
  explicitPolicy: ExplicitPolicy;
  /** The request is for Halloween music, so Halloween tracks may be used. */
  allowHalloween: boolean;
  /** False leaves holiday songs out. Absent: they are allowed. */
  allowHoliday?: boolean;
}

export interface EligibleResult {
  tracks: Track[];
  excluded: { doNotPlay: number; explicit: number; halloween: number; holiday: number };
  /** Tracks in `tracks` whose content rating is unknown (only counted under clean-only). */
  unknownRating: number;
}

export function eligibleTracks(library: readonly Track[], { explicitPolicy, allowHalloween, allowHoliday = true }: Eligibility): EligibleResult {
  const tracks: Track[] = [];
  const excluded = { doNotPlay: 0, explicit: 0, halloween: 0, holiday: 0 };
  let unknownRating = 0;
  for (const track of library) {
    if (track.playPreference === "do-not") {
      excluded.doNotPlay++;
      continue;
    }
    const rating = explicitStatusOf(track);
    if (explicitPolicy === "clean-only" && rating === "explicit") {
      excluded.explicit++;
      continue;
    }
    if (!allowHalloween && isHalloweenTrack(track)) {
      excluded.halloween++;
      continue;
    }
    if (!allowHoliday && isHolidayTrack(track)) {
      excluded.holiday++;
      continue;
    }
    if (explicitPolicy === "clean-only" && rating === "unknown") unknownRating++;
    tracks.push(track);
  }
  return { tracks, excluded, unknownRating };
}
