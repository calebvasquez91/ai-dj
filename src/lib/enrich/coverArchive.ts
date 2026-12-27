/**
 * The Cover Art Archive (coverartarchive.org, run by the Internet Archive and MusicBrainz): the front cover of a MusicBrainz release, or failing
 * that of its release group. The original release is tried first, so a compilation's or a remaster's cover is not used when the original has one.
 * No key is needed; a User-Agent that says who is calling is sent, requests are spaced, and "this release has no cover" is remembered so it is
 * not asked again. Returns the image bytes (checked and resized later by cover.ts); never more than MAX_COVER_BYTES of them.
 */
import type { Fetcher, ProviderCacheStore, RateLimiter } from "@/lib/genre/types";
import { NEGATIVE_CACHE_TTL_MS } from "@/lib/genre/types";
import { MAX_COVER_BYTES } from "@/lib/enrich/cover";

export interface CoverArchiveDeps {
  fetcher: Fetcher;
  cache: ProviderCacheStore;
  limiter: RateLimiter;
  userAgent: string;
}

const BASE = "https://coverartarchive.org";
/** 1200 px is plenty for the 600 px copy; the smaller sizes are tried when it does not exist. */
const SIZES = ["front-1200", "front-500", "front"] as const;

export function createCoverArchive(deps: CoverArchiveDeps) {
  async function fetchFront(kind: "release" | "release-group", mbid: string): Promise<Uint8Array | null> {
    const missKey = `caa-none:${kind}:${mbid}`;
    if ((await deps.cache.get(missKey)) !== undefined) return null;
    for (const size of SIZES) {
      await deps.limiter.acquire("coverart");
      let res: Response;
      try {
        res = await deps.fetcher(`${BASE}/${kind}/${mbid}/${size}`, { headers: { "User-Agent": deps.userAgent, Accept: "image/*" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
      } catch {
        return null;
      }
      if (res.status === 404) continue;
      if (!res.ok) return null;
      const length = Number(res.headers.get("content-length"));
      if (Number.isFinite(length) && length > MAX_COVER_BYTES) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length === 0 || bytes.length > MAX_COVER_BYTES) continue;
      return bytes;
    }
    await deps.cache.set(missKey, "coverart", { none: true }, NEGATIVE_CACHE_TTL_MS);
    return null;
  }

  return {
    /** The front cover for a release, falling back to its release group. Null when neither has one. */
    async front(ids: { releaseMbid?: string | null; releaseGroupMbid?: string | null }): Promise<{ bytes: Uint8Array; from: "release" | "release-group" } | null> {
      if (ids.releaseMbid) {
        const bytes = await fetchFront("release", ids.releaseMbid);
        if (bytes) return { bytes, from: "release" };
      }
      if (ids.releaseGroupMbid) {
        const bytes = await fetchFront("release-group", ids.releaseGroupMbid);
        if (bytes) return { bytes, from: "release-group" };
      }
      return null;
    },
  };
}
export type CoverArchive = ReturnType<typeof createCoverArchive>;
