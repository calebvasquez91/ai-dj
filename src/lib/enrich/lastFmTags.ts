/**
 * Last.fm's raw top tags for a song and its artist (with their 0-100 weights), for the tags box. Uses the same request, cache key and rate limit as
 * the genre job's Last.fm provider (genre/lastFm.ts), so a song that was already classified costs no new request. Needs LASTFM_API_KEY on the
 * server; without it the source is off. Calls carry the app's User-Agent and are spaced 250 ms apart.
 */
import { aliasKey } from "@/lib/genres";
import { cachedJsonGet, HttpError } from "@/lib/genre/http";
import { lastFmErrorBody } from "@/lib/genre/lastFm";
import { cleanTitle, isUnknownArtist, primaryArtist } from "@/lib/genre/names";
import type { Fetcher, ProviderCacheStore, RateLimiter } from "@/lib/genre/types";
import type { RawTag } from "@/lib/enrich/types";

interface LfmBody {
  toptags?: { tag?: { name: string; count?: number | string }[] | { name: string; count?: number | string } };
  error?: number;
}

export interface LastFmTagDeps {
  fetcher: Fetcher;
  cache: ProviderCacheStore;
  limiter: RateLimiter;
  userAgent: string;
  apiKey: () => string | undefined;
  sleep?: (ms: number) => Promise<void>;
}

function listOf(body: LfmBody | null, source: RawTag["source"]): RawTag[] {
  if (!body || body.error) return [];
  const raw = body.toptags?.tag;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list
    .map((t) => ({ name: String(t.name ?? ""), weight: Math.max(0, Math.min(100, Number(t.count) || 0)), source }))
    .filter((t) => t.name !== "");
}

export function createLastFmTags(deps: LastFmTagDeps) {
  async function top(method: "track.gettoptags" | "artist.gettoptags", artist: string, track: string | null) {
    const params = new URLSearchParams({ method, artist, autocorrect: "1", format: "json", api_key: deps.apiKey() ?? "" });
    if (track != null) params.set("track", track);
    // Same cache key as genre/lastFm.ts, which never holds the API key.
    const cacheKey = `${method}:${aliasKey(artist)}:${track != null ? aliasKey(track) : ""}`;
    return cachedJsonGet<LfmBody>({ provider: "lastfm", url: `https://ws.audioscrobbler.com/2.0/?${params.toString()}`, cacheKey, fetcher: deps.fetcher, cache: deps.cache, limiter: deps.limiter, headers: { "User-Agent": deps.userAgent }, sleep: deps.sleep, errorBody: lastFmErrorBody });
  }
  return {
    configured: () => Boolean(deps.apiKey()),
    /** Tags of the song and of its artist; throws HttpError on a service failure (the caller records it and may retry). */
    async tags(track: { title: string; artist: string }): Promise<RawTag[]> {
      if (!deps.apiKey() || isUnknownArtist(track.artist)) return [];
      const artist = primaryArtist(track.artist);
      const [t, a] = await Promise.all([top("track.gettoptags", artist, cleanTitle(track.title)), top("artist.gettoptags", artist, null)]);
      return [...listOf(t, "lastfm-track"), ...listOf(a, "lastfm-artist")];
    },
  };
}
export { HttpError };
export type LastFmTags = ReturnType<typeof createLastFmTags>;
