/**
 * The database side of the library interface (library.ts): reads a song with its extra metadata, cover and genre (the genre read-only), and writes a
 * patch in one transaction. The genre tables are never written here. Server-only. Every table beyond Track is new (prisma/enrichment.sql): the
 * callers check enrichTablesReady() first.
 */
import { prisma } from "@/lib/prisma";
import { isMissingTable } from "@/lib/missingTable";
import { meanPeak } from "@/lib/moods";
import { deleteCoverFiles } from "@/lib/enrich/coverStore";
import { emptyMeta, type CoverRow, type EnrichLibrary, type LibraryPatch, type LibraryRecord, type MetaRow } from "@/lib/enrich/library";
import { parseYearsJson } from "@/lib/enrich/years";

function parseJsonArray(json: string | null | undefined): string[] {
  try {
    const v = JSON.parse(json ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function parseSources(json: string | null | undefined): Record<string, string> {
  try {
    const v = JSON.parse(json ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}
function parsePeaks(json: string | null | undefined): number[] | undefined {
  try {
    const v = JSON.parse(json ?? "null") as unknown;
    return Array.isArray(v) ? (v as number[]) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the tables of prisma/enrichment.sql exist. */
export async function enrichTablesReady(): Promise<boolean> {
  try {
    await prisma.enrichRun.findFirst({ select: { id: true } });
    await prisma.trackMeta.findFirst({ select: { trackId: true } });
    await prisma.trackCover.findFirst({ select: { trackId: true } });
    return true;
  } catch (err) {
    if (isMissingTable(err)) return false;
    throw err;
  }
}

const INCLUDE = { meta: true, cover: true, genreInfo: { select: { genre: true, status: true } } } as const;

type Row = NonNullable<Awaited<ReturnType<typeof loadRow>>>;
async function loadRow(trackId: string) {
  return prisma.track.findUnique({ where: { id: trackId }, include: INCLUDE });
}

export function metaFromRow(m: NonNullable<Row["meta"]>): MetaRow {
  return {
    album: m.album, albumArtist: m.albumArtist, trackNumber: m.trackNumber, artistCredit: m.artistCredit,
    originalYear: m.originalYear, extraYears: parseYearsJson(m.yearsJson), yearStatus: m.yearStatus,
    recordingMbid: m.recordingMbid, releaseMbid: m.releaseMbid, releaseGroupMbid: m.releaseGroupMbid, fieldSources: parseSources(m.fieldSourcesJson),
  };
}
export function coverFromRow(c: NonNullable<Row["cover"]>): CoverRow {
  return { source: c.source, hash: c.hash, url600: c.url600, url120: c.url120, releaseMbid: c.releaseMbid };
}
export { parseJsonArray };

export function toRecord(t: Row): LibraryRecord {
  const meta: MetaRow | null = t.meta ? metaFromRow(t.meta) : null;
  const cover: CoverRow | null = t.cover ? coverFromRow(t.cover) : null;
  return {
    id: t.id, title: t.title, artist: t.artist, durationSec: t.durationSec, tags: parseJsonArray(t.tagsJson),
    genre: t.genreInfo?.genre ?? null, genreStatus: t.genreInfo?.status ?? null,
    bpm: t.bpm, energy: meanPeak(parsePeaks(t.waveformPeaksJson)), meta, cover,
  };
}

export const prismaLibrary: EnrichLibrary = {
  async load(trackId) {
    const row = await loadRow(trackId);
    return row ? toRecord(row) : null;
  },

  async apply(trackId, patch: LibraryPatch) {
    const old = await prisma.trackCover.findUnique({ where: { trackId }, select: { hash: true, url600: true, url120: true } });
    await prisma.$transaction(async (tx) => {
      if (patch.track) {
        const data: { title?: string; artist?: string; tagsJson?: string } = {};
        if (patch.track.title !== undefined) data.title = patch.track.title;
        if (patch.track.artist !== undefined) data.artist = patch.track.artist;
        if (patch.track.tags !== undefined) data.tagsJson = JSON.stringify(patch.track.tags);
        if (Object.keys(data).length > 0) {
          await tx.track.update({ where: { id: trackId }, data });
          // The listening statistics keep their own copy of the name (the admin's rename does the same), or one song would be listed twice.
          const history = { ...(data.title !== undefined ? { title: data.title } : {}), ...(data.artist !== undefined ? { artist: data.artist } : {}) };
          if (Object.keys(history).length > 0) await tx.playEvent.updateMany({ where: { trackId }, data: history });
        }
      }
      if (patch.meta) {
        const m = patch.meta;
        const cols = {
          ...(m.album !== undefined ? { album: m.album } : {}),
          ...(m.albumArtist !== undefined ? { albumArtist: m.albumArtist } : {}),
          ...(m.trackNumber !== undefined ? { trackNumber: m.trackNumber } : {}),
          ...(m.artistCredit !== undefined ? { artistCredit: m.artistCredit } : {}),
          ...(m.originalYear !== undefined ? { originalYear: m.originalYear } : {}),
          ...(m.extraYears !== undefined ? { yearsJson: JSON.stringify(m.extraYears) } : {}),
          ...(m.yearStatus !== undefined ? { yearStatus: m.yearStatus } : {}),
          ...(m.recordingMbid !== undefined ? { recordingMbid: m.recordingMbid } : {}),
          ...(m.releaseMbid !== undefined ? { releaseMbid: m.releaseMbid } : {}),
          ...(m.releaseGroupMbid !== undefined ? { releaseGroupMbid: m.releaseGroupMbid } : {}),
          ...(m.fieldSources !== undefined ? { fieldSourcesJson: JSON.stringify(m.fieldSources) } : {}),
        };
        await tx.trackMeta.upsert({ where: { trackId }, create: { trackId, ...cols }, update: cols });
      }
      if (patch.cover === null) await tx.trackCover.deleteMany({ where: { trackId } });
      else if (patch.cover) {
        const c = patch.cover;
        await tx.trackCover.upsert({
          where: { trackId },
          create: { trackId, hash: c.hash, source: c.source, url600: c.url600, url120: c.url120, releaseMbid: c.releaseMbid },
          update: { hash: c.hash, source: c.source, url600: c.url600, url120: c.url120, releaseMbid: c.releaseMbid },
        });
      }
    });
    // A picture nothing refers to any more is deleted from storage (best effort).
    if (patch.cover !== undefined && old?.hash && old.hash !== (patch.cover?.hash ?? "")) {
      const still = await prisma.trackCover.count({ where: { hash: old.hash } });
      if (still === 0) await deleteCoverFiles(old);
    }
  },
};

export { emptyMeta };
