/**
 * Finding the artists and playlists a request names ("songs with Sabrina Carpenter", "something like Nashville Party"), against the names that are really in the
 * library. Many artist names are ordinary words (More, Smooth, Future, Queen), so those count only when the wording says they are a name. What was recognised is
 * taken out of the request before the genre reader sees it, so a name is never also read as a genre or a mood. Pure.
 */
import { aliasKey, normalize } from "@/lib/genres";
import { normalizeMood } from "@/lib/moodTags";
import { PROFILES } from "@/lib/curate/profiles";
import { VOCABULARY } from "@/lib/curate/vocabulary";
import { splitArtists } from "@/lib/searchResults";
import type { Track } from "@/types/music";

export interface PlaylistSignal {
  name: string;
  trackIds: readonly string[];
}

export interface Mentions {
  /** Artists named, as the library spells them. */
  artists: string[];
  /** The person asked for the named artists and nobody else ("only Drake"). */
  artistOnly: boolean;
  /** A playlist named as the model for the new one. */
  like: string | null;
  /** The request without the names. */
  rest: string;
}

export const MAX_NAMED_ARTISTS = 5;
const LONGEST_NAME = 6;

const ORDINARY = new Set(
  [
    "for a an the and or of with to my me some that is in on at it i we us you want make create build give get put play add need playlist song songs music track tracks mix set list only just no not",
    "like from by feat ft more most some other all any new old best top good great hot cool big little hit hits classic vibe vibes feel feeling mood party club chill dance love night day summer winter",
    "fire heat sun rain sky moon star gold silver blue red black white green pink grey rose angel amor case common dash drama dream energy ex fine fun future game garbage grace justice kiss mint monster",
    "mustard mystic nice paradise phoenix pluto poison problem queen king lady boy girl man baby rainbow refresh regard seal sea seventeen smooth spice stale sublime switch tank theme total traffic train",
    "trouble twice vice vintage wave wild yes soul sweet easy hard raw bright run work drive car time heavy air born burns beam belly blink cameo carnage cousin eve holly foreigner hawk haze maze breezy hour hours minutes",
    ...VOCABULARY.flatMap((e) => e.phrases),
    ...Object.values(PROFILES).flatMap((p) => p.keywords),
  ]
    .flatMap((line) => aliasKey(line).split(" "))
    .filter(Boolean)
);

/** Words that put a name after them ("by Queen", "like Future"). */
const CUE = new Set(["by", "from", "featuring", "feat", "ft", "artist"]);
/** After "like", an ordinary word is a name only when the sentence ends there or goes on as a name would ("like Future songs"), so "like smooth R&B" stays a genre. */
const AFTER_NAME = new Set(["songs", "music", "tracks", "and", "type", "vibes", "style"]);

interface Token {
  key: string;
  word: number;
}

function tokensOf(words: readonly string[]): Token[] {
  return words.flatMap((w, word) => aliasKey(w).split(" ").filter(Boolean).map((key) => ({ key, word })));
}

interface Named {
  display: string;
  count: number;
}

/** Every artist in the library by the key a request would be matched on, with and without a leading "the". */
export function artistIndex(library: readonly Track[]): Map<string, Named> {
  const index = new Map<string, Named>();
  for (const track of library) {
    for (const name of splitArtists(track.artist)) {
      const key = aliasKey(name);
      if (!key) continue;
      const entry = index.get(key) ?? { display: name, count: 0 };
      entry.count++;
      index.set(key, entry);
    }
  }
  for (const [key, entry] of [...index]) {
    if (key.startsWith("the ") && !index.has(key.slice(4))) index.set(key.slice(4), entry);
  }
  return index;
}

/** A first name typed alone means the much better known artist it starts ("sabrina" is Sabrina Carpenter, not a one-song "Sabrina"). */
function fuller(key: string, entry: Named | undefined, index: ReadonlyMap<string, Named>): Named | undefined {
  if (key.includes(" ")) return entry;
  let best: Named | undefined;
  for (const [other, named] of index) if (other.startsWith(`${key} `) && (!best || named.count > best.count)) best = named;
  return best && entry && best.count >= Math.max(5, entry.count * 5) ? best : entry;
}

const isStyleWord = (phrase: string) => normalize(phrase) != null || normalizeMood(phrase) != null;

/** Whether an ordinary word (or run of them) at tokens[i..i+size) is being used as a name. */
function cuedAsName(tokens: readonly Token[], i: number, size: number): boolean {
  const before = tokens[i - 1]?.key;
  if (before && CUE.has(before)) return true;
  const after = tokens[i + size]?.key;
  return before === "like" && (after == null || AFTER_NAME.has(after));
}

function playlistKeys(name: string): string[] {
  const parts = [name, ...(name.includes(":") ? name.split(":") : [])];
  return [...new Set(parts.map((p) => aliasKey(p)).filter(Boolean))];
}

export function findMentions(request: string, library: readonly Track[], playlists: readonly PlaylistSignal[] = []): Mentions {
  const words = request.split(/\s+/).filter(Boolean);
  const tokens = tokensOf(words);
  const taken = new Array<boolean>(tokens.length).fill(false);
  const free = (i: number, size: number) => !taken.slice(i, i + size).some(Boolean);
  const phraseAt = (i: number, size: number) => tokens.slice(i, i + size).map((t) => t.key).join(" ");
  const take = (i: number, size: number) => taken.fill(true, i, i + size);

  // Playlists first: "Nashville Party" is the playlist, not an occasion.
  let like: string | null = null;
  const lists = new Map<string, string>();
  for (const p of playlists) for (const key of playlistKeys(p.name)) if (!lists.has(key)) lists.set(key, p.name);
  for (let size = LONGEST_NAME; size >= 1 && !like; size--) {
    for (let i = 0; i + size <= tokens.length; i++) {
      const phrase = phraseAt(i, size);
      const name = lists.get(phrase);
      if (!name || isStyleWord(phrase)) continue;
      // A one-word playlist name is too easy to say by accident: it needs "my ... playlist".
      if (size === 1 && !(tokens[i - 1]?.key === "my" && tokens[i + 1]?.key === "playlist")) continue;
      like = name;
      take(i, size);
      break;
    }
  }

  const index = artistIndex(library);
  const artists: string[] = [];
  let artistOnly = false;
  for (let size = LONGEST_NAME; size >= 1; size--) {
    for (let i = 0; i + size <= tokens.length; i++) {
      if (artists.length >= MAX_NAMED_ARTISTS) break;
      if (!free(i, size)) continue;
      const phrase = phraseAt(i, size);
      const entry = fuller(phrase, index.get(phrase), index);
      if (!entry) continue;
      if (size === 1 && (phrase.length < 3 || /^\d+s?$/.test(phrase))) continue;
      const ordinary = isStyleWord(phrase) || phrase.split(" ").every((w) => ORDINARY.has(w));
      if (ordinary && !cuedAsName(tokens, i, size)) continue;
      take(i, size);
      if (!artists.includes(entry.display)) artists.push(entry.display);
      const before = tokens[i - 1]?.key;
      const after = tokens[i + size]?.key;
      if (before === "only" || before === "just" || (after === "only" && before !== "clean")) artistOnly = true;
    }
  }

  const used = new Set(tokens.filter((_, i) => taken[i]).map((t) => t.word));
  return { artists, artistOnly, like, rest: words.filter((_, i) => !used.has(i)).join(" ") };
}
