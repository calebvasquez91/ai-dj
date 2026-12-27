/**
 * Cover art image handling: check that bytes are really a picture of a type we accept, refuse the ones that would cost too much memory to open,
 * and turn one into the two stored copies (600 px and a 120 px square thumbnail), as JPEG with every piece of metadata (EXIF, ICC, comments)
 * dropped by the re-encode. The copies are named by the hash of the 600 px one, so every song of an album that carries the same picture shares one
 * stored image. Uses jimp (MIT, pure JavaScript, no native code). Pure apart from the decoding: no storage here (coverStore.ts keeps the files).
 */
import { createHash } from "node:crypto";
import { Jimp } from "jimp";

export type CoverFormat = "jpeg" | "png" | "gif";

/** The largest picture file accepted, and the largest it may be in pixels per side (a 12 MB PNG can be 10,000 px wide and hold gigabytes decoded), and how many pixels in all. */
export const MAX_COVER_BYTES = 12 * 1024 * 1024;
export const MAX_COVER_SIDE = 4000;
/** Decoded, a picture takes 4 bytes a pixel and is copied twice more when resized: 12 megapixels is about 48 MB, the most a request may spend. */
export const MAX_COVER_PIXELS = 12_000_000;
export const MIN_COVER_SIDE = 32;
export const COVER_SIZE = 600;
export const THUMB_SIZE = 120;

export class CoverError extends Error {}

/** What the bytes are, from their first bytes (never from a file name or a claimed type), or null for anything else. */
export function sniffImageFormat(bytes: Uint8Array): CoverFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "png";
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "gif";
  return null;
}

/** The pixel size read from the file's header, without decoding the picture. Null when it cannot be read. */
export function imageSize(bytes: Uint8Array, format: CoverFormat): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (format === "png") return bytes.length >= 24 ? { width: view.getUint32(16), height: view.getUint32(20) } : null;
  if (format === "gif") return bytes.length >= 10 ? { width: view.getUint16(6, true), height: view.getUint16(8, true) } : null;
  // JPEG: walk the segments to a start-of-frame marker.
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: view.getUint16(i + 5), width: view.getUint16(i + 7) };
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    i += 2 + view.getUint16(i + 2);
  }
  return null;
}

export interface ProcessedCover {
  hash: string;
  jpeg600: Buffer;
  jpeg120: Buffer;
}

/** Checks the bytes and makes the two copies. Throws CoverError, with a message fit to show a person, for anything that is not a usable picture. */
export async function processCover(input: Uint8Array): Promise<ProcessedCover> {
  if (input.length === 0) throw new CoverError("The picture is empty.");
  if (input.length > MAX_COVER_BYTES) throw new CoverError("The picture is larger than 12 MB.");
  const format = sniffImageFormat(input);
  if (!format) throw new CoverError("That file is not a JPEG, PNG or GIF picture.");
  const size = imageSize(input, format);
  if (!size || size.width <= 0 || size.height <= 0) throw new CoverError("The picture could not be read.");
  if (size.width > MAX_COVER_SIDE || size.height > MAX_COVER_SIDE) throw new CoverError(`The picture is larger than ${MAX_COVER_SIDE} px on a side.`);
  if (size.width * size.height > MAX_COVER_PIXELS) throw new CoverError("The picture has too many pixels (the limit is 12 megapixels).");
  if (size.width < MIN_COVER_SIDE || size.height < MIN_COVER_SIDE) throw new CoverError("The picture is too small to be a cover.");
  try {
    const big = await Jimp.read(Buffer.from(input));
    // Fit inside 600 x 600 without enlarging a smaller picture.
    if (big.width > COVER_SIZE || big.height > COVER_SIZE) big.scaleToFit({ w: COVER_SIZE, h: COVER_SIZE });
    const jpeg600 = Buffer.from(await big.getBuffer("image/jpeg", { quality: 82 }));
    const thumb = big.clone().cover({ w: THUMB_SIZE, h: THUMB_SIZE });
    const jpeg120 = Buffer.from(await thumb.getBuffer("image/jpeg", { quality: 78 }));
    return { hash: createHash("sha1").update(jpeg600).digest("hex").slice(0, 24), jpeg600, jpeg120 };
  } catch (err) {
    if (err instanceof CoverError) throw err;
    throw new CoverError("The picture could not be read.");
  }
}

/** A small JPEG (120 px) as a data address for the review screen's preview. */
export function previewDataUrl(processed: ProcessedCover): string {
  return `data:image/jpeg;base64,${processed.jpeg120.toString("base64")}`;
}

/** Where a cover is served from for the browser: the app's own route, never the storage address. */
export function coverPath(hash: string, size: 600 | 120): string {
  return `/api/covers/${hash}/${size}`;
}

export function isCoverHash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{24}$/.test(value);
}
