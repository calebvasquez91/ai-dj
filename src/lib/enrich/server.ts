/**
 * Wires the enrichment job to the real world for the server: the providers with the database cache and the shared rate limiter, the app's own
 * identity in every request, and the keys from the server's environment (never the browser's). Server-only.
 *
 * Keys read here (all optional; a source without its key is simply off and the log says so):
 *   ACOUSTID_API_KEY + FPCALC_PATH  fingerprint to MusicBrainz (same as the genre job; FPCALC_PATH points at a Chromaprint `fpcalc` install)
 *   LASTFM_API_KEY                  Last.fm tag candidates
 *   DISCOGS_TOKEN                   Discogs fallback
 *   ANTHROPIC_API_KEY               Claude Haiku narrows the tag candidates (ENRICH_LLM_MODEL overrides the model id)
 * MusicBrainz and the Cover Art Archive need no key. GENRE_CONTACT_URL goes into the User-Agent.
 */
import { prisma } from "@/lib/prisma";
import { createFingerprintResolver } from "@/lib/genre/fingerprint";
import { createFpcalcFingerprinter } from "@/lib/genre/fpcalc";
import { prismaCache, prismaRateStore } from "@/lib/genre/prismaServices";
import { PROVIDER_MIN_INTERVAL_MS, createRateLimiter } from "@/lib/genre/services";
import { userAgent } from "@/lib/genre/server";
import type { Fetcher, ProviderInput } from "@/lib/genre/types";
import { createCoverArchive } from "@/lib/enrich/coverArchive";
import { CoverError, processCover } from "@/lib/enrich/cover";
import { storeCover } from "@/lib/enrich/coverStore";
import { createDiscogs } from "@/lib/enrich/discogs";
import { readFileMeta } from "@/lib/enrich/fileMeta";
import type { GatherDeps } from "@/lib/enrich/gather";
import type { CoverMaker, CoverRow } from "@/lib/enrich/library";
import { createLastFmTags } from "@/lib/enrich/lastFmTags";
import { createMusicBrainzFacts } from "@/lib/enrich/musicbrainzFacts";
import { createTagLlm } from "@/lib/enrich/tagLlm";

const fetcher: Fetcher = (url, init) => fetch(url, init);

const INTERVALS = { ...PROVIDER_MIN_INTERVAL_MS, coverart: 300, discogs: 1100 };

export function buildServices() {
  const cache = prismaCache();
  const limiter = createRateLimiter(INTERVALS, prismaRateStore());
  const ua = userAgent();
  return {
    cache,
    mb: createMusicBrainzFacts({ fetcher, cache, limiter, userAgent: ua }),
    discogs: createDiscogs({ fetcher, cache, limiter, userAgent: ua, token: () => process.env.DISCOGS_TOKEN }),
    lastfm: createLastFmTags({ fetcher, cache, limiter, userAgent: ua, apiKey: () => process.env.LASTFM_API_KEY }),
    cover: createCoverArchive({ fetcher, cache, limiter, userAgent: ua }),
    llm: createTagLlm({ fetcher, cache, apiKey: () => process.env.ANTHROPIC_API_KEY }),
    fingerprint: createFingerprintResolver({ fingerprinter: createFpcalcFingerprinter(process.env.FPCALC_PATH), fetcher, cache, limiter, userAgent: ua, apiKey: () => process.env.ACOUSTID_API_KEY }),
  };
}

/** Which providers have what they need, for the admin screen's "keys" panel. Names only, never a value. */
export function providerStatus(): { id: string; label: string; ready: boolean; needs: string }[] {
  return [
    { id: "file-tags", label: "File tags", ready: true, needs: "nothing" },
    { id: "acoustid", label: "AcoustID fingerprint", ready: Boolean(process.env.ACOUSTID_API_KEY && process.env.FPCALC_PATH), needs: "ACOUSTID_API_KEY and FPCALC_PATH (a Chromaprint fpcalc install on the server)" },
    { id: "musicbrainz", label: "MusicBrainz", ready: true, needs: "nothing (no key; one request a second)" },
    { id: "discogs", label: "Discogs", ready: Boolean(process.env.DISCOGS_TOKEN), needs: "DISCOGS_TOKEN" },
    { id: "cover-art-archive", label: "Cover Art Archive", ready: true, needs: "nothing (no key)" },
    { id: "lastfm", label: "Last.fm tags", ready: Boolean(process.env.LASTFM_API_KEY), needs: "LASTFM_API_KEY" },
    { id: "llm", label: "Claude Haiku tag choice", ready: Boolean(process.env.ANTHROPIC_API_KEY), needs: "ANTHROPIC_API_KEY" },
  ];
}

type Services = ReturnType<typeof buildServices>;

export function gatherDepsFor(input: ProviderInput, services: Services = buildServices()): GatherDeps {
  const local = input.source === "local" && input.storageKey;
  return {
    readFile: local ? () => readFileMeta(input.storageKey!, input.mimeType ?? "audio/mpeg") : null,
    fingerprint: services.fingerprint,
    mb: services.mb,
    discogs: services.discogs,
    lastfm: services.lastfm,
    cover: services.cover,
    llm: services.llm,
  };
}

/** Makes the stored cover for an approved cover proposal: reads the song's embedded picture again, or fetches the archive's. Throws CoverError with a readable message. */
export function coverMaker(services: Services = buildServices()): CoverMaker {
  return async (proposal, trackId): Promise<CoverRow> => {
    let bytes: Uint8Array | null = null;
    if (proposal.source === "embedded") {
      const t = await prisma.track.findUnique({ where: { id: trackId }, select: { storageKey: true, mimeType: true } });
      const read = t ? await readFileMeta(t.storageKey, t.mimeType) : null;
      bytes = read?.picture ?? null;
      if (!bytes) throw new CoverError("the song's file no longer has an embedded picture");
    } else {
      const art = await services.cover.front({ releaseMbid: proposal.releaseMbid, releaseGroupMbid: proposal.releaseGroupMbid });
      bytes = art?.bytes ?? null;
      if (!bytes) throw new CoverError("the Cover Art Archive no longer has this cover");
    }
    const stored = await storeCover(await processCover(bytes));
    return { source: proposal.source, hash: stored.hash, url600: stored.url600, url120: stored.url120, releaseMbid: proposal.releaseMbid ?? null };
  };
}

/** A cover a person chose: stored and recorded as "manual" (locked against the job). */
export async function setManualCover(trackId: string, bytes: Uint8Array): Promise<CoverRow> {
  const stored = await storeCover(await processCover(bytes));
  return { source: "manual", hash: stored.hash, url600: stored.url600, url120: stored.url120, releaseMbid: null };
}

/**
 * On import: reads the new song's embedded picture and stores it as its cover (only when it has none). Best effort and silent: a song with no picture,
 * an unreadable one, or a server without the tables simply keeps the generated cover. Never writes anything but TrackCover.
 */
export async function extractEmbeddedCover(trackId: string): Promise<boolean> {
  try {
    const t = await prisma.track.findUnique({ where: { id: trackId }, select: { source: true, storageKey: true, mimeType: true, cover: { select: { trackId: true } } } });
    if (!t || t.source !== "local" || t.cover) return false;
    const read = await readFileMeta(t.storageKey, t.mimeType);
    if (!read?.picture) return false;
    const stored = await storeCover(await processCover(read.picture));
    await prisma.trackCover.upsert({
      where: { trackId },
      create: { trackId, hash: stored.hash, source: "embedded", url600: stored.url600, url120: stored.url120 },
      update: {},
    });
    return true;
  } catch (err) {
    if (!(err instanceof CoverError)) console.warn("Could not read an embedded cover on import:", err instanceof Error ? err.message : err);
    return false;
  }
}
