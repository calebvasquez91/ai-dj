/**
 * Release years for the enrichment job. originalYear is the earliest legitimate release of the RECORDING; every other year is kept with why it
 * exists (a remaster, a remix, a re-release, a compilation), so "released 1986, remastered 2014" stores 1986 and 2014 as a remaster, and a 1999
 * remix of a 1995 song stores 1995 and 1999 as a remix. Decades group by originalYear. Version markers in a title ("(Remastered 2011)",
 * "(Club Mix)", "(Radio Edit)", "(Live)") are read here too, because a remix or a live take must not take the studio recording's year.
 * Pure.
 */
import type { YearEntry, YearKind, YearValue } from "@/lib/enrich/types";

export type MarkerKind = "remaster" | "remix" | "edit" | "live" | "version";

export interface VersionMarker {
  kind: MarkerKind;
  /** The year the marker names ("Remastered 2011"), when it does. */
  year?: number;
  text: string;
}

const YEAR = String.raw`(?:19|20)\d{2}`;
const MARKER_PARTS: { kind: MarkerKind; re: RegExp }[] = [
  { kind: "remaster", re: new RegExp(String.raw`\b(?:(${YEAR})\s+)?(?:digital(?:ly)?\s+)?re-?master(?:ed)?(?:\s+(${YEAR}))?\b`, "i") },
  { kind: "remix", re: /\b(?:remix|re-?mix|rework|re-?work|bootleg|mashup|vip|dub mix|club mix|extended mix|extended version|12" mix|12 inch|flip)\b/i },
  { kind: "edit", re: /\b(?:radio edit|single edit|edit|clean edit|dirty edit|short version|radio version|intro edit)\b/i },
  { kind: "live", re: /\b(?:live|unplugged|acoustic version|in concert|session)\b/i },
  { kind: "version", re: /\b(?:demo|instrumental|a cappella|acapella|mono|stereo|alternate|alt version|original mix|album version|single version|version)\b/i },
];

/** The parenthesised, bracketed and " - suffix" parts of a title, which is where version markers live. */
function titleParts(title: string): string[] {
  const parts: string[] = [];
  for (const m of title.matchAll(/[([]([^)\]]*)[)\]]/g)) parts.push(m[1]);
  const dash = /\s[-–—]\s(.+)$/.exec(title);
  if (dash) parts.push(dash[1]);
  return parts;
}

/** The version markers in a title, in order, without duplicates. A title with no markers returns an empty list. */
export function detectVersionMarkers(title: string): VersionMarker[] {
  const out: VersionMarker[] = [];
  for (const part of titleParts(title)) {
    for (const { kind, re } of MARKER_PARTS) {
      const m = re.exec(part);
      if (!m) continue;
      const year = kind === "remaster" ? Number(m[1] ?? m[2]) || undefined : undefined;
      if (!out.some((o) => o.kind === kind && o.year === year)) out.push({ kind, ...(year ? { year } : {}), text: part.trim() });
    }
  }
  return out;
}

export function hasMarker(markers: readonly VersionMarker[], kind: MarkerKind): boolean {
  return markers.some((m) => m.kind === kind);
}

/** A release the recording appeared on, reduced to what the years need. */
export interface ReleaseFact {
  year: number;
  /** "Album" | "Single" | "EP" | ... from MusicBrainz's release group, or null. */
  primaryType: string | null;
  /** "Compilation" | "Live" | "Remix" | "Soundtrack" | "DJ-mix" ... */
  secondaryTypes: string[];
  /** "Official" | "Bootleg" | "Promotion" ... */
  status: string | null;
  title: string;
  disambiguation: string;
}

const REISSUE = /\b(?:re-?issue|re-?release|anniversary|expanded|deluxe|collector'?s|legacy edition|special edition)\b/i;
const REMASTER = /\bre-?master(?:ed)?\b/i;

const isCompilation = (r: ReleaseFact) => r.secondaryTypes.some((t) => /^(compilation|dj-mix|mixtape)/i.test(t));
const isLiveOrRemix = (r: ReleaseFact) => r.secondaryTypes.some((t) => /^(live|remix|demo|interview|spokenword|audiobook)/i.test(t));
const isOfficial = (r: ReleaseFact) => (r.status ?? "Official") === "Official";

export interface YearInput {
  title: string;
  /** MusicBrainz's first-release-date of the matched recording. */
  recordingFirstYear?: number | null;
  releases?: readonly ReleaseFact[];
  /** The year the file's own tags carry. */
  fileYear?: number | null;
  /** For a remix: the year of the recording it remixes (MusicBrainz's "remix of" relation). */
  remixOfYear?: number | null;
}

export interface YearResult {
  value: YearValue;
  /** 0-1 modifier for how sure the years are; 1 when everything agrees. */
  agreement: number;
  /** Set when the years conflict or could not be explained: the song goes to review. */
  conflict?: string;
}

const validYear = (y: number | null | undefined): y is number => typeof y === "number" && Number.isInteger(y) && y >= 1900 && y <= 2100;

function earliest(years: (number | null | undefined)[]): number | null {
  const ok = years.filter(validYear);
  return ok.length ? Math.min(...ok) : null;
}

/**
 * The years of one song. The original year is the earliest official release that is not a compilation, a live album or a remix album, and never
 * later than MusicBrainz's own first-release-date. Other years are added only with evidence for their kind:
 *  - remaster: the title says so (with its year, or the file's year), or a release in that year is called a remaster;
 *  - remix: the title is a remix; its original is the remixed recording's year (remixOfYear), and the remix's own year is the file's or the recording's;
 *  - re-release: the file's year matches a later official re-issue (reissue, deluxe, anniversary);
 *  - compilation: the file's year matches a compilation release.
 * A file year later than the original that none of these explains is a conflict (the song goes to review), as is a remix whose original is unknown.
 */
export function resolveYears(input: YearInput): YearResult {
  const markers = detectVersionMarkers(input.title);
  const releases = input.releases ?? [];
  const isRemix = hasMarker(markers, "remix");
  const extra: YearEntry[] = [];
  const addExtra = (year: number | null | undefined, kind: YearKind) => {
    if (validYear(year) && !extra.some((e) => e.year === year && e.kind === kind)) extra.push({ year, kind });
  };

  const studio = releases.filter((r) => isOfficial(r) && !isCompilation(r) && !isLiveOrRemix(r));
  const studioFirst = earliest(studio.map((r) => r.year));
  let originalYear: number | null;
  let conflict: string | undefined;

  if (isRemix) {
    const remixYear = earliest([input.recordingFirstYear, studioFirst]) ?? (validYear(input.fileYear) ? input.fileYear : null);
    if (validYear(input.remixOfYear)) {
      originalYear = input.remixOfYear;
      if (remixYear != null && remixYear > originalYear) addExtra(remixYear, "remix");
    } else {
      originalYear = null;
      conflict = "this is a remix and the year of the original recording is not known";
      if (remixYear != null) addExtra(remixYear, "remix");
    }
  } else {
    originalYear = earliest([input.recordingFirstYear, studioFirst]);
    if (originalYear == null && validYear(input.fileYear) && markers.every((m) => m.kind !== "remaster" && m.kind !== "live")) {
      // Only the file's own tag: usable, but it may be a reissue's year, so it is reported as less sure below.
      originalYear = input.fileYear;
    }
  }

  const original = originalYear;
  if (original != null && !isRemix) {
    for (const m of markers) {
      if (m.kind === "remaster") {
        const year = m.year ?? (validYear(input.fileYear) && input.fileYear > original ? input.fileYear : null);
        if (year != null && year > original) addExtra(year, "remaster");
      }
    }
    const fileYear = validYear(input.fileYear) ? input.fileYear : null;
    if (fileYear != null && fileYear > original && !extra.some((e) => e.year === fileYear)) {
      const same = releases.filter((r) => r.year === fileYear && isOfficial(r));
      if (same.some((r) => REMASTER.test(`${r.title} ${r.disambiguation}`))) addExtra(fileYear, "remaster");
      else if (same.some((r) => isCompilation(r))) addExtra(fileYear, "compilation");
      else if (same.some((r) => REISSUE.test(`${r.title} ${r.disambiguation}`) || !isLiveOrRemix(r))) addExtra(fileYear, "re-release");
      else conflict = `the file says ${fileYear} but the earliest release is ${original}, and nothing explains the later year`;
    } else if (fileYear != null && fileYear < original) {
      conflict = `the file says ${fileYear}, earlier than the earliest release found (${original})`;
    }
    if (hasMarker(markers, "live") && !conflict) conflict = "the title says this is a live version, so the studio recording's year may not be its year";
  }
  extra.sort((a, b) => a.year - b.year);
  const agreement = conflict ? 0.6 : originalYear == null ? 0.5 : validYear(input.fileYear) && input.recordingFirstYear != null && input.fileYear === originalYear ? 1 : 0.95;
  return { value: { originalYear, extra }, agreement, ...(conflict ? { conflict } : {}) };
}

/** How a song's years are shown: "1986" for a plain original, "1986 / 2014 remaster" or "1995 / 1999 remix" otherwise. */
export function formatYears(value: YearValue): string {
  if (value.originalYear == null) return value.extra.map((e) => `${e.year} ${e.kind}`).join(" / ");
  return [String(value.originalYear), ...value.extra.map((e) => `${e.year} ${e.kind}`)].join(" / ");
}

/** The decade a song groups under, by its original year ("1980s"); null with no original year. */
export function decadeOf(originalYear: number | null | undefined): string | null {
  return validYear(originalYear) ? `${Math.floor(originalYear / 10) * 10}s` : null;
}

export function parseYearsJson(json: string | null | undefined): YearEntry[] {
  try {
    const parsed = JSON.parse(json ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e): e is YearEntry => !!e && typeof e === "object" && validYear((e as YearEntry).year) && ["remaster", "remix", "re-release", "compilation"].includes((e as YearEntry).kind));
  } catch {
    return [];
  }
}
