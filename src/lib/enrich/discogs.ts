/**
 * Discogs, the fallback for a song MusicBrainz does not know: a text search for the artist and track, reduced to an album and the earliest year of a
 * non-compilation release. It never gives a recording id, so what it says is capped at medium confidence (proposal.ts) and goes to review. Needs
 * DISCOGS_TOKEN (a personal access token from discogs.com/settings/developers) on the server; without it the source is simply off. Discogs requires
 * a descriptive User-Agent and allows 60 requests a minute with a token; calls here are spaced a second apart and cached. The picture Discogs
 * lists is never used (its images are not free to reuse).
 */
import { cachedJsonGet, HttpError } from "@/lib/genre/http";
import { cleanTitle, isUnknownArtist, primaryArtist } from "@/lib/genre/names";
import type { Fetcher, ProviderCacheStore, RateLimiter } from "@/lib/genre/types";
import { nameSimilarity } from "@/lib/enrich/match";
import type { MatchFacts } from "@/lib/enrich/proposal";

interface DiscogsResult {
  title?: string;
  year?: string | number;
  format?: string[];
  type?: string;
}
interface DiscogsSearch {
  results?: DiscogsResult[];
}

export interface DiscogsDeps {
  fetcher: Fetcher;
  cache: ProviderCacheStore;
  limiter: RateLimiter;
  userAgent: string;
  token: () => string | undefined;
}

/** Discogs titles read "Artist - Album" (sometimes "Artist (2) - Album"). */
function splitTitle(title: string | undefined): { artist: string; album: string } | null {
  const m = /^(.+?)\s+-\s+(.+)$/.exec(title ?? "");
  return m ? { artist: m[1].replace(/\s*\(\d+\)$/, ""), album: m[2] } : null;
}

export function createDiscogs(deps: DiscogsDeps) {
  return {
    configured: () => Boolean(deps.token()),
    async find(track: { title: string; artist: string }): Promise<MatchFacts | null> {
      const token = deps.token();
      if (!token || isUnknownArtist(track.artist)) return null;
      const artist = primaryArtist(track.artist);
      const params = new URLSearchParams({ type: "release", track: cleanTitle(track.title), artist, per_page: "10" });
      const body = await cachedJsonGet<DiscogsSearch>({
        provider: "discogs",
        url: `https://api.discogs.com/database/search?${params.toString()}`,
        cacheKey: `search:${params.toString()}`,
        fetcher: deps.fetcher,
        cache: deps.cache,
        limiter: deps.limiter,
        headers: { "User-Agent": deps.userAgent, Authorization: `Discogs token=${token}` },
      }).catch((err) => {
        if (err instanceof HttpError) throw err;
        throw err;
      });
      const hits = (body?.results ?? [])
        .map((r) => ({ r, parts: splitTitle(r.title), year: Number(r.year) }))
        .filter((h) => h.parts && nameSimilarity(h.parts.artist, artist) >= 0.9 && Number.isInteger(h.year) && h.year >= 1900 && h.year <= 2100)
        .filter((h) => !(h.r.format ?? []).some((f) => /compilation/i.test(f)));
      if (hits.length === 0) return null;
      hits.sort((a, b) => a.year - b.year);
      const first = hits[0];
      return { source: "discogs", confidence: 0.6, album: first.parts!.album, recordingFirstYear: first.year, releases: [] };
    },
  };
}
export type Discogs = ReturnType<typeof createDiscogs>;
