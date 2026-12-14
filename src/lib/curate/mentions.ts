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
  /** Artists the request asks to leave out ("without Drake"). */
  excluded: string[];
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

/** Words that turn a name into one to leave out ("without Drake", "no more Drake"). */
const NEGATOR = new Set(["without", "no", "not", "except", "excluding", "exclude", "minus", "skip", "avoid", "never", "dont", "none", "nothing"]);
/** Words that can sit between a negator and the name it leaves out ("no more songs by Drake", "don't play Drake"). */
const BETWEEN = new Set(["any", "more", "the", "of", "songs", "song", "tracks", "music", "stuff", "by", "from", "featuring", "feat", "ft", "artist", "want", "play", "include", "add", "put", "use", "hear"]);
/** What can follow "Drake only" and still leave "only" about Drake; in "Drake, only clean songs" it is about something else. */
const ONLY_TAIL = new Set(["songs", "song", "tracks", "track", "music", "stuff", "please", "for", "playlist", "mix"]);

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

/** Whether a name is made of nothing but genre, era, mood, occasion and everyday words, each possibly several words long ("r and b"). */
function styleOnly(keys: readonly string[]): boolean {
  if (keys.length === 0) return true;
  for (let n = keys.length; n >= 1; n--) {
    const head = keys.slice(0, n).join(" ");
    const known = isStyleWord(head) || (n === 1 && (ORDINARY.has(head) || /^\d+s?$/.test(head)));
    if (known && styleOnly(keys.slice(n))) return true;
  }
  return false;
}

/** Whether the words at tokens[i..i+size) are asked for as a playlist, rather than happening to spell one ("80s R&B for a wedding"). */
function askedForAsList(tokens: readonly Token[], i: number, size: number): boolean {
  if (i === 0 && size === tokens.length) return true;
  const before = tokens[i - 1]?.key;
  const before2 = tokens[i - 2]?.key ?? "";
  const after = tokens[i + size]?.key;
  if (before === "like" || before === "as" || before === "from" || before === "off") return true;
  if (before === "my") return before2 === "like" || after === "playlist" || after === "list";
  if (before === "playlist") return before2 === "the" || before2 === "my";
  if (before === "to") return before2 === "similar" || before2 === "close";
  if (before === "on") return before2 === "based";
  return before === "of" && ["vibe", "vibes", "feel", "sound"].includes(before2);
}

/** Where the words that leave out the name at tokens[i] begin, or null when none do. A comma or full stop ends their reach. */
function negationStart(tokens: readonly Token[], i: number, endsClause: (at: number) => boolean): number | null {
  let j = i - 1;
  while (j >= 0 && !endsClause(j) && BETWEEN.has(tokens[j].key)) j--;
  if (j < 0 || endsClause(j)) return null;
  const word = tokens[j].key;
  const before = tokens[j - 1]?.key ?? "";
  if (NEGATOR.has(word)) return j;
  // "instead of Drake" leaves Drake out; "instead play Drake" asks for Drake.
  if (word === "instead" && tokens[j + 1]?.key === "of") return j;
  if (word === "t" && ["don", "doesn", "isn", "can", "won"].includes(before)) return j - 1;
  if (word === "but" && ["anything", "everything", "anyone", "anybody", "everyone", "everybody", "all"].includes(before)) return j - 1;
  if (word === "than" && (before === "other" || before === "rather")) return j - 1;
  if (word === "for" && before === "except") return j - 1;
  return null;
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
      // A name made only of genre, era, mood and occasion words ("80s R&B", "Reggaeton Party") is a request, unless it is asked for as a playlist.
      if (styleOnly(tokens.slice(i, i + size).map((t) => t.key)) && !askedForAsList(tokens, i, size)) continue;
      like = name;
      take(i, size);
      break;
    }
  }

  const index = artistIndex(library);
  const matches: { start: number; size: number; display: string }[] = [];
  for (let size = LONGEST_NAME; size >= 1; size--) {
    for (let i = 0; i + size <= tokens.length; i++) {
      if (matches.length >= MAX_NAMED_ARTISTS * 2) break;
      if (!free(i, size)) continue;
      const phrase = phraseAt(i, size);
      const entry = fuller(phrase, index.get(phrase), index);
      if (!entry) continue;
      if (size === 1 && (phrase.length < 3 || /^\d+s?$/.test(phrase))) continue;
      const ordinary = isStyleWord(phrase) || phrase.split(" ").every((w) => ORDINARY.has(w));
      // "Drake or Future", "without Drake and Future": the last of a list of names is a name too.
      const joiner = tokens[i - 1]?.key;
      const joined = joiner === "or" || joiner === "nor" || (joiner === "and" && tokens.slice(0, i).some((t) => NEGATOR.has(t.key)));
      const alternative = !isStyleWord(phrase) && joined && taken[i - 2] === true && tokens[i + size] == null;
      if (ordinary && !cuedAsName(tokens, i, size) && !alternative) continue;
      take(i, size);
      matches.push({ start: i, size, display: entry.display });
    }
  }

  // Read in the order they were said, so "no Drake or Future" leaves both out.
  matches.sort((a, b) => a.start - b.start);
  const wordOf = (at: number) => words[tokens[at].word];
  const endsClause = (at: number) => /[,.;!?]$/.test(wordOf(at));
  const artists: string[] = [];
  const excluded: string[] = [];
  let artistOnly = false;
  let leftOutUpTo: number | null = null;
  for (const { start, size, display } of matches) {
    const end = start + size;
    const before = tokens[start - 1]?.key;
    const before2 = tokens[start - 2]?.key;
    const gap = leftOutUpTo == null ? -1 : start - leftOutUpTo;
    const listed = (gap === 1 && (before === "or" || before === "and" || before === "nor")) || (gap === 0 && wordOf(start - 1).endsWith(","));
    const from = listed ? start - gap : negationStart(tokens, start, endsClause);
    if (from != null) {
      taken.fill(true, from, start);
      if (!excluded.includes(display)) excluded.push(display);
      leftOutUpTo = end;
      continue;
    }
    leftOutUpTo = null;
    if (!artists.includes(display)) artists.push(display);
    const leading = (before === "only" || before === "just") && before2 !== "not" && before2 !== "t";
    const nothingBut = before === "but" && before2 === "nothing";
    const trailing = tokens[end]?.key === "only" && !endsClause(end - 1) && (endsClause(end) || tokens[end + 1] == null || ONLY_TAIL.has(tokens[end + 1].key));
    if (leading || nothingBut || trailing) artistOnly = true;
  }

  const used = new Set(tokens.filter((_, i) => taken[i]).map((t) => t.word));
  return {
    artists: artists.filter((a) => !excluded.includes(a)).slice(0, MAX_NAMED_ARTISTS),
    artistOnly,
    excluded: excluded.slice(0, MAX_NAMED_ARTISTS),
    like,
    rest: words.filter((_, i) => !used.has(i)).join(" "),
  };
}
