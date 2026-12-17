// The FX catalog the admin reviews and edits (app/(app)/admin/fx): how a search box becomes a database query, how an FX sound is shaped into a table
// row, and which sounds count as "untagged" or "playlist-only". Pure (no database calls, no server-only imports: the table component uses the types and
// constants), so it is all unit-tested; the route under app/api/admin/fx does the reading. Changing or deleting a sound goes through /api/fx/[id], which
// has its own admin check.
import type { Prisma } from "@/generated/prisma/client";
import { cleanText, MAX_NAME_LENGTH, MAX_TAGS, MAX_TAG_LENGTH } from "@/lib/apiValidation";
import type { FxCategory } from "@/types/music";

export const FX_PAGE_SIZES = [25, 50, 100, 250] as const;
export const FX_DEFAULT_PAGE_SIZE = 50;
export const FX_SORT_KEYS = ["name", "category", "duration", "bpm", "key", "added"] as const;
export type FxSortKey = (typeof FX_SORT_KEYS)[number];
export type FxSortDir = "asc" | "desc";

/** The kinds of FX sound, in the order the filter shows them. */
export const FX_CATEGORY_LIST: readonly FxCategory[] = ["transition", "loop", "effect", "background", "vocal"];

/** "all" is every sound; "locked" the ones only certain playlists may use (a playlist affinity is set); "untagged" the ones with no tags to find them by. */
export const FX_FILTERS = ["all", "locked", "untagged"] as const;
export type FxFilter = (typeof FX_FILTERS)[number];

export type FxQuery = { q: string; page: number; pageSize: number; sort: FxSortKey; dir: FxSortDir; category: FxCategory | null; filter: FxFilter };

const MAX_SEARCH_WORDS = 6;
/** The characters a JSON array of strings is built from (a quote, brackets, a comma, a backslash). */
const JSON_PUNCTUATION = /["[\],\\]/;
/** How an empty list is stored in the two JSON text columns (a missing value counts as empty too). */
const EMPTY_LISTS = ["[]", ""];

function intParam(value: string | null, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** The catalog's query from the URL's search parameters: everything is clamped to something the database can be asked, nothing is trusted. */
export function parseFxQuery(params: URLSearchParams): FxQuery {
  const size = intParam(params.get("pageSize"), FX_DEFAULT_PAGE_SIZE);
  const sort = params.get("sort");
  const category = params.get("category");
  const filter = params.get("filter");
  return {
    q: cleanText(params.get("q"), 120),
    page: Math.min(intParam(params.get("page"), 1), 100_000),
    pageSize: (FX_PAGE_SIZES as readonly number[]).includes(size) ? size : FX_DEFAULT_PAGE_SIZE,
    sort: (FX_SORT_KEYS as readonly string[]).includes(sort ?? "") ? (sort as FxSortKey) : "name",
    dir: params.get("dir") === "desc" ? "desc" : "asc",
    category: (FX_CATEGORY_LIST as readonly string[]).includes(category ?? "") ? (category as FxCategory) : null,
    filter: (FX_FILTERS as readonly string[]).includes(filter ?? "") ? (filter as FxFilter) : "all",
  };
}

const insensitive = "insensitive" as const;

export const untaggedWhere: Prisma.FxSoundWhereInput = { tagsJson: { in: EMPTY_LISTS } };
export const lockedWhere: Prisma.FxSoundWhereInput = { NOT: { playlistAffinityJson: { in: EMPTY_LISTS } } };

/**
 * The database filter for the search box and the chips. Every word has to match something about the sound (so "scratch 95" narrows rather than
 * widens): its name, file name, category, key, a tag, a playlist it is locked to, or, for a number, its BPM to within half a beat.
 */
export function fxWhere(query: Pick<FxQuery, "q" | "category" | "filter">): Prisma.FxSoundWhereInput {
  const words = query.q.split(/\s+/).filter(Boolean).slice(0, MAX_SEARCH_WORDS);
  const and: Prisma.FxSoundWhereInput[] = words.map((word) => {
    const n = Number(word);
    const options: Prisma.FxSoundWhereInput[] = [
      { name: { contains: word, mode: insensitive } },
      { fileName: { contains: word, mode: insensitive } },
      { category: { contains: word, mode: insensitive } },
      { key: { contains: word, mode: insensitive } },
    ];
    // Tags and playlists are stored as JSON text (["halloween","spooky"]), so a word holding the JSON's own punctuation would match every tagged sound: leave them out for it.
    if (!JSON_PUNCTUATION.test(word)) {
      options.push({ tagsJson: { contains: word, mode: insensitive } }, { playlistAffinityJson: { contains: word, mode: insensitive } });
    }
    if (Number.isFinite(n) && n > 0 && n <= 1000) options.push({ bpm: { gte: n - 0.5, lte: n + 0.5 } });
    return { OR: options };
  });
  if (query.category) and.push({ category: query.category });
  if (query.filter === "locked") and.push(lockedWhere);
  if (query.filter === "untagged") and.push(untaggedWhere);
  return and.length > 0 ? { AND: and } : {};
}

/** The sort the table asked for, with the sound's id as the tie-break so pages never repeat or skip a sound. Sounds with no BPM or key go last. */
export function fxOrderBy(sort: FxSortKey, dir: FxSortDir): Prisma.FxSoundOrderByWithRelationInput[] {
  const tie: Prisma.FxSoundOrderByWithRelationInput = { id: "asc" };
  switch (sort) {
    case "name":
      return [{ name: dir }, tie];
    case "category":
      return [{ category: dir }, { name: "asc" }, tie];
    case "duration":
      return [{ durationSec: dir }, { name: "asc" }, tie];
    case "bpm":
      return [{ bpm: { sort: dir, nulls: "last" } }, { name: "asc" }, tie];
    case "key":
      return [{ key: { sort: dir, nulls: "last" } }, { name: "asc" }, tie];
    case "added":
      return [{ createdAt: dir }, tie];
  }
}

/** What the table needs of each FX row in the database. */
export const FX_SELECT = {
  id: true,
  name: true,
  fileName: true,
  storageKey: true,
  mimeType: true,
  category: true,
  durationSec: true,
  bpm: true,
  key: true,
  tagsJson: true,
  playlistAffinityJson: true,
  createdAt: true,
  user: { select: { email: true } },
} satisfies Prisma.FxSoundSelect;

export type FxSelected = Prisma.FxSoundGetPayload<{ select: typeof FX_SELECT }>;

/** One FX sound as the table shows it. */
export interface FxRow {
  id: string;
  name: string;
  fileName: string;
  /** Where the audio plays from (the Blob address, or the app's own audio route when files are kept on disk). */
  sourceUrl: string;
  mimeType: string;
  category: FxCategory;
  durationSec: number;
  bpm: number | null;
  key: string | null;
  tags: string[];
  /** The playlists or themes this sound is reserved for ("spooky", "halloween"); empty means any playlist may use it. */
  playlistAffinity: string[];
  /** The account that added it, or null when that is not known. */
  addedBy: string | null;
  addedAt: number;
}

/** A JSON text column as a list of strings; anything that is not one (a bad row, a missing value) is an empty list rather than a broken page. */
export function parseList(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function toFxRow(fx: FxSelected, sourceUrl: string): FxRow {
  return {
    id: fx.id,
    name: fx.name,
    fileName: fx.fileName,
    sourceUrl,
    mimeType: fx.mimeType,
    category: (FX_CATEGORY_LIST as readonly string[]).includes(fx.category) ? (fx.category as FxCategory) : "effect",
    durationSec: fx.durationSec,
    bpm: fx.bpm,
    key: fx.key,
    tags: parseList(fx.tagsJson),
    playlistAffinity: parseList(fx.playlistAffinityJson),
    addedBy: fx.user?.email ?? null,
    addedAt: fx.createdAt.getTime(),
  };
}

/** The longest key the server keeps (app/api/fx/[id] cuts anything longer without saying so). */
export const FX_MAX_KEY_LENGTH = 16;

/**
 * Why a typed value cannot be saved as it is, or null when it can. The server shortens a too-long name, key or tag without a word, so the table says so
 * first instead of showing "saved" for something other than what was typed. Limits match app/api/fx/[id] (MAX_NAME_LENGTH, 16, MAX_TAGS, MAX_TAG_LENGTH).
 */
export function fxEditProblem(field: "name" | "key" | "list", text: string): string | null {
  const value = text.trim();
  if (field === "name") {
    if (value === "") return "A sound needs a name.";
    return value.length > MAX_NAME_LENGTH ? `A name can be at most ${MAX_NAME_LENGTH} characters.` : null;
  }
  if (field === "key") return value.length > FX_MAX_KEY_LENGTH ? `A key can be at most ${FX_MAX_KEY_LENGTH} characters.` : null;
  const items = value.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  if (items.some((item) => item.length > MAX_TAG_LENGTH)) return `Each entry can be at most ${MAX_TAG_LENGTH} characters.`;
  const distinct = new Set(items.map((item) => item.toLowerCase())).size;
  return distinct > MAX_TAGS ? `At most ${MAX_TAGS} entries.` : null;
}

/** A length as the table shows it: "0.3 s" under ten seconds, "1:05" after. */
export function formatFxLength(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds < 10) return `${Math.round(seconds * 10) / 10} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
