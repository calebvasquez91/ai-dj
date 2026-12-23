/**
 * The tags box (Track.tagsJson) rules of the enrichment job. Every tag the job writes is ONE lowercase word (letters only: no spaces, hyphens,
 * digits or phrases, so "hip-hop" is "hiphop" and years never become tags). Moods come from a controlled vocabulary (3 to 6 per song);
 * subgenres come from the genre taxonomy's own labels and aliases (1 to 4 per song) and go here, never in the genre field. The list the job
 * leaves behind is de-duplicated and capped at 12, and a tag somebody already put there is never removed or changed.
 * Pure: the providers, the model call and the database are elsewhere.
 */
import { GENRES, aliasKey, normalizeMany } from "@/lib/genres";
import { normalizeMood } from "@/lib/moodTags";
import { MAX_TAGS, MOODS_MAX, SUBGENRES_MAX, type RawTag } from "@/lib/enrich/types";

/** The controlled mood and energy vocabulary. Every word is a valid tag word. */
export const MOOD_VOCAB = [
  "energetic", "groovy", "funky", "sad", "melodic", "hype", "happy", "chill", "dark", "smooth",
  "romantic", "aggressive", "dreamy", "uplifting", "nostalgic", "bouncy", "soulful", "mellow", "anthemic",
] as const;
export type MoodWord = (typeof MOOD_VOCAB)[number];

const MOOD_SET: ReadonlySet<string> = new Set(MOOD_VOCAB);

/** What other tags say for a vocabulary mood (checked before lib/moodTags.ts, whose canonical set is a different list). */
const MOOD_ALIASES: Record<MoodWord, string[]> = {
  energetic: ["energy", "energetic", "energizing", "upbeat", "high energy", "lively", "powerful", "intense", "driving"],
  groovy: ["groove", "grooves", "groovy", "grooving", "in the groove"],
  funky: ["funky", "funk vibes", "funkadelic"],
  sad: ["sad", "sadness", "melancholy", "melancholic", "heartbreak", "heartbroken", "breakup", "depressing", "lonely", "tearjerker", "sad songs"],
  melodic: ["melodic", "melody", "melodious", "tuneful", "catchy"],
  hype: ["hype", "pumped", "pump up", "turn up", "banger", "bangers", "gym hype", "hyphy"],
  happy: ["happy", "happiness", "cheerful", "feel good", "feelgood", "joyful", "sunny", "good vibes", "fun", "positive"],
  chill: ["chill", "chillout", "chill out", "relax", "relaxing", "relaxed", "calm", "calming", "laid back", "laidback", "easy listening"],
  dark: ["dark", "moody", "brooding", "gloomy", "eerie", "haunting", "ominous", "sinister", "gothic"],
  smooth: ["smooth", "silky", "slick", "sleek"],
  romantic: ["romantic", "romance", "love", "love songs", "love song", "sensual", "sexy", "makeout", "slow jam", "slow jams"],
  aggressive: ["aggressive", "angry", "anger", "rage", "brutal", "fierce", "hard", "heavy", "raw"],
  dreamy: ["dreamy", "dream", "ethereal", "atmospheric", "hazy", "spacey", "airy", "trippy", "lush"],
  uplifting: ["uplifting", "inspiring", "inspirational", "hopeful", "triumphant", "empowering", "euphoric"],
  nostalgic: ["nostalgic", "nostalgia", "throwback", "throwbacks", "retro vibes", "memories", "sentimental"],
  bouncy: ["bouncy", "bounce", "bouncing"],
  soulful: ["soulful", "soul vibes", "full of soul"],
  mellow: ["mellow", "mellow vibes", "soft", "gentle"],
  anthemic: ["anthemic", "anthem", "anthems", "stadium", "singalong", "sing along"],
};

const MOOD_LOOKUP: ReadonlyMap<string, MoodWord> = (() => {
  const map = new Map<string, MoodWord>();
  for (const word of MOOD_VOCAB) {
    map.set(aliasKey(word), word);
    for (const alias of MOOD_ALIASES[word]) if (!map.has(aliasKey(alias))) map.set(aliasKey(alias), word);
  }
  return map;
})();

/** moodTags.ts's canonical moods that mean a vocabulary mood. The rest (party, workout, focus, sleep...) are occasions, not moods: dropped. */
const CANONICAL_TO_VOCAB: Record<string, MoodWord> = {
  chill: "chill", energetic: "energetic", romantic: "romantic", sad: "sad", happy: "happy", dark: "dark", dreamy: "dreamy",
  aggressive: "aggressive", uplifting: "uplifting", nostalgic: "nostalgic",
};

/** The vocabulary mood a tag names, or null when it names none. */
export function toMoodWord(rawTag: string): MoodWord | null {
  const key = aliasKey(rawTag);
  if (!key || key.length > 40) return null;
  const direct = MOOD_LOOKUP.get(key);
  if (direct) return direct;
  const canonical = normalizeMood(rawTag);
  return canonical ? (CANONICAL_TO_VOCAB[canonical] ?? null) : null;
}

export function isMoodWord(word: string): word is MoodWord {
  return MOOD_SET.has(word);
}

const TAG_WORD = /^[a-z]{2,24}$/;

/** Whether a string is acceptable as a tag the job writes: one lowercase word of letters. */
export function isTagWord(word: unknown): word is string {
  return typeof word === "string" && TAG_WORD.test(word);
}

/** A label as one tag word: "Hip-Hop" -> "hiphop", "Deep House" -> "deephouse", "R&B" -> "rnb". Null when nothing usable is left. */
export function toTagWord(label: string): string | null {
  const word = label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/(?<=[a-z])&(?=[a-z])/g, "n")
    .replace(/[^a-z]/g, "");
  return isTagWord(word) ? word : null;
}

/** Subgenre tag word -> the genre it belongs to, built from the taxonomy's own labels. The top-level genres are in too (genreWords). */
const SUBGENRE_PARENT: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const g of GENRES) for (const s of g.subgenres) {
    const word = toTagWord(s.label);
    if (word && !map.has(word)) map.set(word, g.label);
  }
  return map;
})();
const GENRE_WORDS: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const g of GENRES) {
    const word = toTagWord(g.label);
    if (word && !map.has(word)) map.set(word, g.label);
  }
  return map;
})();

export function subgenreWords(): string[] {
  return [...SUBGENRE_PARENT.keys()];
}
export function isSubgenreWord(word: string): boolean {
  return SUBGENRE_PARENT.has(word) || GENRE_WORDS.has(word);
}
/** The genre label a subgenre (or genre) tag word belongs to. */
export function genreOfWord(word: string): string | null {
  return SUBGENRE_PARENT.get(word) ?? GENRE_WORDS.get(word) ?? null;
}

export interface ScoredWord {
  word: string;
  score: number;
}

/** How much a source's tag counts: the song's own Last.fm tags most, the artist's less, MusicBrainz's votes a little less again. */
const SOURCE_FACTOR: Record<RawTag["source"], number> = { "lastfm-track": 1, "lastfm-artist": 0.6, musicbrainz: 0.7, file: 0.5 };

/**
 * Sorts raw tags (Last.fm, MusicBrainz) into moods and subgenres. Anything that is neither falls away: years and decades, "seen live",
 * "favorite", "female vocalists", an artist's name. A subgenre is found through the taxonomy's aliases (so "uk drill" is "drill" and "synth pop" is
 * "synthpop"); a tag that is only a top-level genre ("Hip-Hop") counts as a fallback subgenre word ("hiphop") of lower weight. When the song's
 * genre is known, subgenres of other genres are dropped: a hip-hop song does not get a house subgenre from an artist's side project.
 */
export function sortCandidates(raw: readonly RawTag[], context: { genre?: string | null } = {}): { moods: ScoredWord[]; subgenres: ScoredWord[] } {
  const moods = new Map<string, number>();
  const subs = new Map<string, number>();
  const bump = (map: Map<string, number>, word: string, score: number) => map.set(word, (map.get(word) ?? 0) + score);
  for (const tag of raw) {
    const weight = Math.max(0, Math.min(100, Number.isFinite(tag.weight) ? tag.weight : 0)) / 100;
    const score = Math.max(0.05, weight) * SOURCE_FACTOR[tag.source];
    const mood = toMoodWord(tag.name);
    if (mood) {
      bump(moods, mood, score);
      continue;
    }
    for (const node of normalizeMany(tag.name)) {
      const word = toTagWord(node.subgenre ?? node.genre);
      if (!word) continue;
      bump(subs, word, node.subgenre ? score : score * 0.5);
    }
  }
  const genre = context.genre ?? null;
  const subgenres = [...subs.entries()]
    .filter(([word]) => !genre || genreOfWord(word) === genre || genreOfWord(word) == null)
    .map(([word, score]) => ({ word, score }))
    .sort((a, b) => b.score - a.score);
  return { moods: [...moods.entries()].map(([word, score]) => ({ word, score })).sort((a, b) => b.score - a.score), subgenres };
}

const HIGH_ENERGY_MOODS: ReadonlySet<string> = new Set(["hype", "energetic", "aggressive", "bouncy", "anthemic"]);
const LOW_ENERGY_MOODS: ReadonlySet<string> = new Set(["chill", "mellow", "dreamy"]);

/**
 * Checks energy moods against what the Audio Engineer measured, so a 70 BPM low-energy ballad is never "hype": a slow song that is not loud
 * loses its high-energy moods, and a fast loud one loses its calm ones. With nothing measured (bpm and energy null) nothing is judged.
 */
export function moodFitsAudio(mood: string, audio: { bpm: number | null; energy: number | null }): boolean {
  const { bpm, energy } = audio;
  if (HIGH_ENERGY_MOODS.has(mood)) {
    if (energy != null && energy < 0.25) return false;
    if (bpm != null && bpm < 85 && (energy == null || energy < 0.5)) return false;
  }
  if (LOW_ENERGY_MOODS.has(mood) && bpm != null && energy != null && bpm >= 140 && energy >= 0.6) return false;
  return true;
}

export function filterMoodsByAudio(moods: readonly string[], audio: { bpm: number | null; energy: number | null }): string[] {
  return moods.filter((m) => moodFitsAudio(m, audio));
}

/** The model's (or the local picker's) choice, checked: moods only from the vocabulary, subgenres only from the allowed words, counts trimmed. */
export function validateTagChoice(
  raw: { moods?: unknown; subgenres?: unknown } | null | undefined,
  allowedSubgenres: ReadonlySet<string>,
  audio: { bpm: number | null; energy: number | null }
): { moods: string[]; subgenres: string[] } {
  const take = <T extends string>(value: unknown, ok: (w: string) => boolean, limit: number): T[] => {
    const out: T[] = [];
    for (const item of Array.isArray(value) ? value : []) {
      if (typeof item !== "string") continue;
      const word = toTagWord(item);
      if (word && ok(word) && !out.includes(word as T)) out.push(word as T);
      if (out.length >= limit) break;
    }
    return out;
  };
  const moods = filterMoodsByAudio(take(raw?.moods, isMoodWord, MOODS_MAX + 4), audio).slice(0, MOODS_MAX);
  const subgenres = take(raw?.subgenres, (w) => allowedSubgenres.has(w) && isSubgenreWord(w), SUBGENRES_MAX);
  return { moods, subgenres };
}

/** The local choice with no model: the best-scoring moods that fit the audio (at most 6) and subgenres (at most 4). */
export function chooseLocally(
  candidates: { moods: readonly ScoredWord[]; subgenres: readonly ScoredWord[] },
  audio: { bpm: number | null; energy: number | null }
): { moods: string[]; subgenres: string[] } {
  return {
    moods: filterMoodsByAudio(candidates.moods.map((m) => m.word), audio).slice(0, MOODS_MAX),
    subgenres: candidates.subgenres.map((s) => s.word).slice(0, SUBGENRES_MAX),
  };
}

/**
 * Appends new tags to a song's existing ones. What is there is kept exactly (nobody's tag is removed, reordered or reworded, even one that is
 * not a single lowercase word); each new tag must pass isTagWord, not repeat an existing one (case-insensitively), and fit under the cap.
 * A list already at the cap gets nothing.
 */
export function mergeTags(existing: readonly string[], additions: readonly string[], cap = MAX_TAGS): { tags: string[]; added: string[] } {
  const tags = [...existing];
  const seen = new Set(tags.map((t) => t.toLowerCase()));
  const added: string[] = [];
  for (const raw of additions) {
    if (tags.length >= cap) break;
    const word = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (!isTagWord(word) || seen.has(word)) continue;
    seen.add(word);
    tags.push(word);
    added.push(word);
  }
  return { tags, added };
}
