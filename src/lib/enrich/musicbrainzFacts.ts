/**
 * The MusicBrainz side of enrichment: find the recording a song is (a text search, or the id a fingerprint or the file's own tags gave), and read
 * its facts: the exact title and artist credit (with featured artists), the releases it appeared on with their dates and types, the original release
 * (the earliest official studio one, never a compilation or a live album), the album, album artist and track number, the genres and tags people voted,
 * and for a remix the recording it remixes. Free, open data, so it follows their rules: a User-Agent that says who is calling, one request a second
 * (the shared RateLimiter, the same slot the genre job uses), and every answer cached (genre/http.ts). Server-side only; tests give it a fake fetcher.
 */
import { cachedJsonGet, HttpError } from "@/lib/genre/http";
import { cleanTitle, isUnknownArtist, primaryArtist } from "@/lib/genre/names";
import type { Fetcher, ProviderCacheStore, RateLimiter } from "@/lib/genre/types";
import { scoreMatch } from "@/lib/enrich/match";
import type { MatchFacts } from "@/lib/enrich/proposal";
import type { RawTag } from "@/lib/enrich/types";
import { yearOfDate } from "@/lib/genre/musicBrainz";
import type { ReleaseFact } from "@/lib/enrich/years";

const MB = "https://musicbrainz.org/ws/2";

interface MbNamed {
  name: string;
  count?: number;
}
interface MbCredit {
  name?: string;
  joinphrase?: string;
  artist?: { id: string; name?: string };
}
interface MbRelease {
  id: string;
  title?: string;
  date?: string;
  status?: string;
  disambiguation?: string;
  "release-group"?: { id: string; "primary-type"?: string; "secondary-types"?: string[]; "first-release-date"?: string };
  "artist-credit"?: MbCredit[];
}
interface MbRelation {
  type?: string;
  direction?: string;
  recording?: { id: string; title?: string };
}
export interface MbRecordingJson {
  id: string;
  title?: string;
  length?: number;
  score?: number;
  "first-release-date"?: string;
  "artist-credit"?: MbCredit[];
  releases?: MbRelease[];
  genres?: MbNamed[];
  tags?: MbNamed[];
  relations?: MbRelation[];
}
interface MbSearch {
  recordings?: MbRecordingJson[];
}
interface MbReleaseJson extends MbRelease {
  media?: { tracks?: { number?: string; position?: number; recording?: { id: string } }[] }[];
}

export interface MusicBrainzDeps {
  fetcher: Fetcher;
  cache: ProviderCacheStore;
  limiter: RateLimiter;
  userAgent: string;
  sleep?: (ms: number) => Promise<void>;
}

const lucene = (s: string) => s.replace(/(["\\])/g, "\\$1");

/** "A feat. B" from a MusicBrainz artist credit (each name followed by its own join phrase). */
export function creditString(credit: MbCredit[] | undefined): string {
  return (credit ?? []).map((c) => `${c.name ?? c.artist?.name ?? ""}${c.joinphrase ?? ""}`).join("").replace(/\s+/g, " ").trim();
}

export function creditNames(credit: MbCredit[] | undefined): string[] {
  return (credit ?? []).map((c) => c.name ?? c.artist?.name ?? "").filter(Boolean);
}

/** The releases of a recording reduced to what the years need. */
export function releaseFacts(releases: readonly MbRelease[] | undefined): ReleaseFact[] {
  const out: ReleaseFact[] = [];
  for (const r of releases ?? []) {
    const year = yearOfDate(r.date);
    if (year == null) continue;
    out.push({
      year,
      primaryType: r["release-group"]?.["primary-type"] ?? null,
      secondaryTypes: r["release-group"]?.["secondary-types"] ?? [],
      status: r.status ?? null,
      title: r.title ?? "",
      disambiguation: r.disambiguation ?? "",
    });
  }
  return out;
}

const TYPE_RANK: Record<string, number> = { Album: 0, Single: 1, EP: 2 };

/** The original release: the earliest dated official release that is not a compilation, live, remix or demo release; Album before Single before EP on the same date. */
export function pickOriginalRelease(releases: readonly MbRelease[] | undefined): MbRelease | null {
  const studio = (releases ?? []).filter((r) => {
    if (yearOfDate(r.date) == null) return false;
    if ((r.status ?? "Official") !== "Official") return false;
    const secondary = r["release-group"]?.["secondary-types"] ?? [];
    return !secondary.some((t) => /^(compilation|live|remix|dj-mix|mixtape|demo|soundtrack|spokenword|interview|audiobook)/i.test(t));
  });
  studio.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || (TYPE_RANK[a["release-group"]?.["primary-type"] ?? ""] ?? 9) - (TYPE_RANK[b["release-group"]?.["primary-type"] ?? ""] ?? 9));
  return studio[0] ?? null;
}

export function recordingTags(recording: MbRecordingJson): RawTag[] {
  const out: RawTag[] = [];
  for (const list of [recording.genres, recording.tags]) {
    for (const t of list ?? []) out.push({ name: t.name, weight: Math.min(100, 20 * Math.max(1, t.count ?? 1)), source: "musicbrainz" });
  }
  return out;
}

export function createMusicBrainzFacts(deps: MusicBrainzDeps) {
  const get = <T>(path: string) =>
    cachedJsonGet<T>({ provider: "musicbrainz", url: `${MB}/${path}`, cacheKey: path, fetcher: deps.fetcher, cache: deps.cache, limiter: deps.limiter, headers: { "User-Agent": deps.userAgent }, sleep: deps.sleep });

  async function searchBest(track: { title: string; artist: string; durationSec: number }): Promise<{ recording: MbRecordingJson; confidence: number } | null> {
    const title = cleanTitle(track.title);
    // Titles that carry a remix or live marker are searched with it, so the right version can win.
    const query = isUnknownArtist(track.artist) ? `recording:"${lucene(title)}"` : `recording:"${lucene(title)}" AND artist:"${lucene(primaryArtist(track.artist))}"`;
    const found = await get<MbSearch>(`recording?query=${encodeURIComponent(query)}&limit=10&fmt=json`);
    let best: { recording: MbRecordingJson; confidence: number } | null = null;
    for (const r of found?.recordings ?? []) {
      if (!r.title) continue;
      const confidence = scoreMatch(track, { title: r.title, artists: creditNames(r["artist-credit"]), lengthSec: r.length ? r.length / 1000 : null, searchScore: r.score ?? null });
      if (!best || confidence > best.confidence) best = { recording: r, confidence };
    }
    return best;
  }

  async function lookupRecording(mbid: string): Promise<MbRecordingJson | null> {
    return get<MbRecordingJson>(`recording/${mbid}?inc=artists+releases+release-groups+genres+tags+recording-rels&fmt=json`);
  }

  /** The first release year of the recording a remix remixes (null if there is no such relation). */
  async function remixOfYear(recording: MbRecordingJson): Promise<number | null> {
    const rel = (recording.relations ?? []).find((r) => r.type === "remix" && r.recording?.id && r.direction === "forward");
    if (!rel?.recording) return null;
    const original = await get<MbRecordingJson>(`recording/${rel.recording.id}?fmt=json`);
    return yearOfDate(original?.["first-release-date"]);
  }

  async function lookupRelease(mbid: string): Promise<MbReleaseJson | null> {
    return get<MbReleaseJson>(`release/${mbid}?inc=recordings+artist-credits&fmt=json`);
  }

  /** Everything a match gives the job: the recording's facts plus its original release's album, album artist and track number. */
  async function factsFor(recording: MbRecordingJson, confidence: number, source: MatchFacts["source"], wants: { albumDetails: boolean }): Promise<MatchFacts> {
    const credit = creditString(recording["artist-credit"]);
    const original = pickOriginalRelease(recording.releases);
    let albumArtist: string | null = null;
    let trackNumber: number | null = null;
    if (original && wants.albumDetails) {
      const release = await lookupRelease(original.id).catch((err): null => {
        if (err instanceof HttpError) return null;
        throw err;
      });
      if (release) {
        albumArtist = creditString(release["artist-credit"]) || null;
        for (const medium of release.media ?? []) {
          const t = (medium.tracks ?? []).find((x) => x.recording?.id === recording.id);
          if (t) {
            trackNumber = typeof t.position === "number" ? t.position : Number(t.number) || null;
            break;
          }
        }
      }
    }
    const isRemix = (recording.relations ?? []).some((r) => r.type === "remix" && r.direction === "forward");
    return {
      source,
      confidence,
      title: recording.title ?? null,
      artistCredit: credit || null,
      artist: creditNames(recording["artist-credit"])[0] ?? null,
      album: original?.title ?? null,
      albumArtist,
      trackNumber,
      recordingFirstYear: yearOfDate(recording["first-release-date"]),
      releases: releaseFacts(recording.releases),
      remixOfYear: isRemix ? await remixOfYear(recording) : null,
      recordingMbid: recording.id,
      releaseMbid: original?.id ?? null,
      releaseGroupMbid: original?.["release-group"]?.id ?? null,
    };
  }

  return { searchBest, lookupRecording, factsFor };
}

export type MusicBrainzFacts = ReturnType<typeof createMusicBrainzFacts>;
