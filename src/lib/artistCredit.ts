// Reading an artist credit ("310babii, OhGeesy & BlueBucksClan") as the artists it names. This is the one place that decides where one name ends and the next begins:
// the artist pages group by it, and every song row draws its clickable names from it. Pure, so it is tested.

/** A stretch of a credit: an artist's name (`artist` set, and equal to `text`) or what lies between names, which is shown but is not part of any of them. */
export interface CreditPart {
  text: string;
  artist?: string;
}

/**
 * Names that contain something that looks like a separator but are one act; kept whole when a credit is read. Lower case. A new one that shows up in the library
 * goes here. ("/" and "+" never separate, so names like "AC/DC" or "Dan + Shay" need no entry.)
 */
const WHOLE_NAMES = [
  // ", " and "&" inside the name
  "tyler, the creator",
  "earth, wind & fire",
  "earth, wind and fire",
  "crosby, stills & nash",
  "10,000 maniacs",
  // A leader and their band
  "afrika bambaataa & the soul sonic force",
  "amyl & the sniffers",
  "bobby boris pickett & the crypt kickers",
  "diana ross & the supremes",
  "fitz and the tantrums",
  "gladys knight & the pips",
  "heavy d & the boyz",
  "kc & the sunshine band",
  "king gizzard & the lizard wizard",
  "kool & the gang",
  "rev run & the christmas all stars",
  "sharon jones & the dap-kings",
  "siouxsie & the banshees",
  "siouxsie and the banshees",
  "smokey robinson & the miracles",
  "tom petty & the heartbreaker",
  "tom petty & the heartbreakers",
  "tom petty and the heartbreakers",
  "van mccoy & the soul city symphony",
  "will wood and the tapeworms",
  "my life with the thrill kill kult",
  "the mamas & the papas",
  // Duos and groups
  "&lez",
  "&me",
  "above & beyond",
  "alexis & fido",
  "alexis y fido",
  "althea & donna",
  "angel & khriz",
  "angel y khriz",
  "ashford & simpson",
  "baby rasta & gringo",
  "baby rasta y gringo",
  "big & rich",
  "brooks & dunn",
  "chaka demus & pliers",
  "chapter & verse",
  "chase & status",
  "chase and status",
  "coco & breezy",
  "dan & shay",
  "dimitri vegas & like mike",
  "divolly & markward",
  "duke & jones",
  "eli & fur",
  "eric b. & rakim",
  "frankey & sandrino",
  "hall & oates",
  "hector & tito",
  "jowell & randy",
  "louchie lou & michie one",
  "lucas & steve",
  "marcus & martinus",
  "merk & kremont",
  "mumford & sons",
  "nice & smooth",
  "nice & wild",
  "nico & vinz",
  "niiko x swae",
  "peaches & herb",
  "peter bjorn & john",
  "pig & dan",
  "pig&dan",
  "rkm & ken-y",
  "rodney o & joe cooley",
  "ry x",
  "sam & dave",
  "servando & florentino",
  "servando & floretino",
  "simon & garfunkel",
  "sob & rbe",
  "sob x rbe",
  "tanto metro & devonte",
  "tegan and sara",
  "w&w",
  "walker & royce",
  "wisin & yandel",
  "wisin y yandel",
  "years & years",
  "zion & lennox",
  "zion y lennox",
  // Latin bands named "... y ..."
  "amarfis y la banda de atakke",
  "fruko y sus tesos",
  "joe arroyo y la verdad",
  "maykel blanco y su salsa mayor",
  "miguel angel tzul y su marimba orquesta",
  "selena y los dinos",
];

/**
 * What separates the artists of a credit: commas and "&" (with a "ft" or "and" that follows them), and the words "ft", "feat", "featuring", "duet with", "with", "vs",
 * "x", "and" and the Spanish "y" when they stand between spaces. An "x" with another separator right after it ends a name ("Lil Nas X & ...", "Mia X ft ...").
 */
const SEPARATOR =
  /(?:\s*[,&](?:\s*(?:and|ft\.?|feat\.?|featuring)(?=\s))?|\s+(?:ft\.?|feat\.?|featuring|duet\s+with|with|vs\.?|x(?!\s*[,&]|\s+(?:ft\.?|feat\.?|featuring|duet|with|vs\.?|and|x)\s)|×|and|y)(?=\s))\s*/gi;

/** A "(feat. X)" inside a credit: what opens it (group 1) and, when it is closed, the bracket that closes it (group 2). */
const BRACKETED_GUEST = /(\s*[([]\s*(?:ft\.?|feat\.?|featuring|with)\s+)[^()[\]]*([)\]])?/gi;

/** Any other bracketed stretch is part of the name it sits in ("astro.WaVE (astroleo & .WaVE)"), so nothing inside it separates. */
const BRACKETS = /\([^()]*\)|\[[^[\]]*\]/g;

/** Some files carry "Artist - Title" in the artist field: only what comes before the dash names artists. */
const DASH = /\s+[-–—]\s+/;

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** What can be left between two separators without naming anyone: nothing, or stray punctuation and brackets. Other symbols can be a name ("!!!"). */
const LEFTOVER = /^[\s()[\]{}.,&;:'"’|/\\+\-–—_]*$/;

/** `text` with the names that are kept whole blanked out, so that no separator is found inside one. The same length, so positions carry over. */
function hideWholeNames(text: string): string {
  const lower = text.toLowerCase();
  // A few characters change length in lower case, which would put every position after them out.
  if (lower.length !== text.length) return text;
  const chars = text.split("");
  for (const name of WHOLE_NAMES) {
    for (let at = lower.indexOf(name); at >= 0; at = lower.indexOf(name, at + 1)) {
      const before = lower[at - 1] ?? "";
      const after = lower[at + name.length] ?? "";
      if (LETTER_OR_DIGIT.test(before) || LETTER_OR_DIGIT.test(after)) continue; // the middle of a longer word
      chars.fill("_", at, at + name.length);
    }
  }
  return chars.join("");
}

/** Where the separators are, as [start, end) positions in order. */
function separatorSpans(head: string): [number, number][] {
  let masked = hideWholeNames(head);
  const spans: [number, number][] = [];
  for (const match of masked.matchAll(BRACKETED_GUEST)) {
    spans.push([match.index, match.index + match[1].length]);
    if (match[2]) spans.push([match.index + match[0].length - 1, match.index + match[0].length]);
  }
  for (const [start, end] of spans) masked = masked.slice(0, start) + "_".repeat(end - start) + masked.slice(end);
  // A "(feat. ...)" has had its brackets blanked above, so what is left to hide is the other bracketed stretches.
  masked = masked.replace(BRACKETS, (group) => "_".repeat(group.length));
  for (const match of masked.matchAll(SEPARATOR)) spans.push([match.index, match.index + match[0].length]);
  return spans.sort((a, b) => a[0] - b[0]);
}

/**
 * What makes two spellings the same artist: case, accents, spaces, full stops, hyphens, quotes and "!" are ignored ("Jay-Z" is "Jay Z", "Dr. Dre" is "Dr Dre",
 * "Tiësto" is "Tiesto"). "/", "+", "&" and "$" count, so "No/Me" is not "NOME.".
 */
export function artistKey(name: string): string {
  const plain = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); // Latin accents only
  const key = plain.replace(/[\s.'’"\-‐–_!®]/g, "") || plain.trim(); // a name made of nothing but those marks keeps them
  return key === "acdc" ? "ac/dc" : key; // tagged both ways in the library
}

/** Credits already read: the same ones are drawn and grouped over and over, thousands at a time. There are only as many as the library has. */
const readCredits = new Map<string, readonly CreditPart[]>();

/** A credit as names and the text between them, in order. Put together, the parts are the credit again, character for character. */
export function parseArtistCredit(credit: string): readonly CreditPart[] {
  let parts = readCredits.get(credit);
  if (!parts) readCredits.set(credit, (parts = readCredit(credit)));
  return parts;
}

function readCredit(credit: string): CreditPart[] {
  const leading = credit.length - credit.trimStart().length;
  const dash = DASH.exec(credit.trimStart());
  const headEnd = dash ? leading + dash.index : credit.length;
  const head = credit.slice(0, headEnd);

  const parts: CreditPart[] = [];
  const addText = (text: string) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.artist === undefined) last.text += text;
    else parts.push({ text });
  };
  const addSegment = (segment: string) => {
    const name = segment.trim();
    if (LEFTOVER.test(name) || name.toLowerCase() === "unknown artist") return addText(segment);
    const at = segment.indexOf(name);
    addText(segment.slice(0, at));
    parts.push({ text: name, artist: name });
    addText(segment.slice(at + name.length));
  };

  let position = 0;
  for (const [start, end] of separatorSpans(head)) {
    if (start < position) continue;
    addSegment(head.slice(position, start));
    addText(head.slice(start, end));
    position = end;
  }
  addSegment(head.slice(position));
  addText(credit.slice(headEnd));
  return parts;
}

/** The artists named in a credit, each once, in the order given ("A ft B & C" gives A, B and C). An empty or unknown credit gives none. */
export function splitArtists(credit: string): string[] {
  const names = new Map<string, string>();
  for (const { artist } of parseArtistCredit(credit)) {
    if (artist && !names.has(artistKey(artist))) names.set(artistKey(artist), artist);
  }
  return [...names.values()];
}

/** The address of an artist's page. */
export function artistHref(name: string): string {
  return `/artist?name=${encodeURIComponent(name)}`;
}
