/** The rules for feedback screenshots, shared by the pop-up and the server: how many, how big, which kinds, and what a real one looks like inside. */

export const MAX_FEEDBACK_IMAGES = 3;
/** Per picture, after the browser has shrunk it. Three of these as base64 stay under Vercel's 4.5 MB request limit. */
export const MAX_IMAGE_BYTES = 1_000_000;
/** Room for three pictures in base64 plus the text. */
export const MAX_BODY_WITH_IMAGES = MAX_FEEDBACK_IMAGES * Math.ceil((MAX_IMAGE_BYTES * 4) / 3 + 100) + 8_000;

export type ImageType = "image/jpeg" | "image/png" | "image/webp";
export const IMAGE_EXT: Record<ImageType, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** What the bytes really are, from their first few; null for anything that isn't a JPEG, PNG or WebP (an SVG or a web page, say, which could run script). */
export function sniffImage(bytes: Uint8Array): ImageType | null {
  const at = (offset: number, ...want: number[]) => want.every((b, i) => bytes[offset + i] === b);
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

export type ImagesParse = { ok: true; images: { type: ImageType; data: Buffer }[] } | { ok: false; error: string };

/** Reads the `images` a client sent (data: URLs). The type is taken from the bytes, never from what the client says. */
export function parseImages(raw: unknown): ImagesParse {
  if (raw === undefined || raw === null) return { ok: true, images: [] };
  if (!Array.isArray(raw)) return { ok: false, error: "The screenshots couldn't be read." };
  if (raw.length > MAX_FEEDBACK_IMAGES) return { ok: false, error: `Add up to ${MAX_FEEDBACK_IMAGES} screenshots.` };
  const images: { type: ImageType; data: Buffer }[] = [];
  for (const entry of raw) {
    const comma = typeof entry === "string" ? entry.indexOf(";base64,") : -1;
    if (comma < 0) return { ok: false, error: "The screenshots couldn't be read." };
    const data = Buffer.from((entry as string).slice(comma + 8), "base64");
    if (data.length > MAX_IMAGE_BYTES) return { ok: false, error: "One of the screenshots is too big." };
    const type = sniffImage(data);
    if (!type) return { ok: false, error: "Screenshots need to be JPEG, PNG or WebP pictures." };
    images.push({ type, data });
  }
  return { ok: true, images };
}

export interface StoredImage {
  key: string;
  type: ImageType;
}

/** The stored list, or an empty one for anything unusable. */
export function readImagesJson(json: string | null | undefined): StoredImage[] {
  if (!json) return [];
  try {
    const list: unknown = JSON.parse(json);
    if (!Array.isArray(list)) return [];
    return list.filter((i): i is StoredImage => typeof i?.key === "string" && typeof i?.type === "string" && i.type in IMAGE_EXT);
  } catch {
    return [];
  }
}
