/**
 * Which songs have a cover, for the track and playlist responses. One small read of the TrackCover table (a row per song that has one), best effort:
 * before prisma/enrichment.sql has been run, or if the read fails, no song has a cover and every song keeps its generated one. Server-only.
 */
import { prisma } from "@/lib/prisma";
import { coverPath } from "@/lib/enrich/cover";

export type CoverMap = ReadonlyMap<string, { hash: string; source: string }>;

export async function loadCoverMap(): Promise<CoverMap> {
  const out = new Map<string, { hash: string; source: string }>();
  try {
    const rows = await prisma.trackCover.findMany({ where: { hash: { not: "" }, source: { not: "none" } }, select: { trackId: true, hash: true, source: true } });
    for (const r of rows) out.set(r.trackId, { hash: r.hash, source: r.source });
  } catch {
    // no table yet (or no cover table in a test): nobody has a cover
  }
  return out;
}

/** The cover fields a client Track carries for a song: the 120 px copy as thumbnailUrl (every list), the 600 px as coverUrl (Now Playing, the lock screen). Nothing for a song without a cover. */
export function coverFields(trackId: string, covers: CoverMap | undefined): { thumbnailUrl?: string; coverUrl?: string; coverSource?: "embedded" | "coverartarchive" | "manual" } {
  const c = covers?.get(trackId);
  if (!c || !c.hash) return {};
  const source = c.source === "embedded" || c.source === "coverartarchive" || c.source === "manual" ? c.source : undefined;
  return { thumbnailUrl: coverPath(c.hash, 120), coverUrl: coverPath(c.hash, 600), ...(source ? { coverSource: source } : {}) };
}
