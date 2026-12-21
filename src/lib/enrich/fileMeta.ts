/**
 * Reads what a stored audio file's own tags say for the enrichment job: title, artist, album artist, album, track number, the year and original
 * year, the MusicBrainz ids a tagger such as Picard writes, and the embedded picture (ID3 APIC, FLAC / Vorbis picture, MP4 covr). Server-only
 * (it opens the stored file). Never reads the genre.
 */
import { parseStored } from "@/lib/genre/fileTagReader";
import type { FileFacts } from "@/lib/enrich/proposal";

export interface FileRead {
  facts: FileFacts;
  /** The embedded front cover's bytes, if the file has one. */
  picture: Uint8Array | null;
}

const clean = (v: string | undefined | null): string | null => {
  const t = (v ?? "").replace(/\s+/g, " ").trim();
  return t === "" ? null : t;
};

function yearIn(value: number | string | undefined): number | null {
  const n = typeof value === "number" ? value : /^(\d{4})/.exec(value ?? "")?.[1] ? Number(/^(\d{4})/.exec(value ?? "")![1]) : NaN;
  return Number.isInteger(n) && n >= 1900 && n <= 2100 ? n : null;
}

const uuid = (v: string | undefined | null) => (v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v.toLowerCase() : null);

export async function readFileMeta(storageKey: string, mimeType: string): Promise<FileRead | null> {
  const parsed = await parseStored(storageKey, mimeType, 25_000, { duration: false, skipCovers: false, skipPostHeaders: true });
  if (!parsed) return null;
  const c = parsed.common;
  const pictures = c.picture ?? [];
  const front = pictures.find((p) => /front/i.test(p.type ?? "")) ?? pictures[0];
  return {
    facts: {
      title: clean(c.title),
      artist: clean(c.artist),
      albumArtist: clean(c.albumartist),
      album: clean(c.album),
      trackNumber: c.track?.no && c.track.no > 0 ? c.track.no : null,
      year: yearIn(c.year ?? c.date),
      originalYear: yearIn(c.originalyear ?? c.originaldate),
      recordingMbid: uuid(c.musicbrainz_recordingid),
      releaseMbid: uuid(c.musicbrainz_albumid),
      releaseGroupMbid: uuid(c.musicbrainz_releasegroupid),
    },
    picture: front?.data && front.data.length > 0 ? front.data : null,
  };
}
