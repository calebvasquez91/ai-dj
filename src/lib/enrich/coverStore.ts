/**
 * Where cover pictures live. The two resized copies of a picture are stored once under the hash of the 600 px copy (covers/<hash>-600.jpg and
 * -120.jpg), in whichever storage backend the app uses (a local folder in development, Vercel Blob in production), so every song of an album that
 * carries the same picture shares them. They are served only through the app's own signed-in route (api/covers/[hash]/[size]), never by their
 * storage address, so the browser keeps one origin (the waveform colours read the picture's pixels) and the address does not leave the app.
 * Server-only.
 */
import { deleteBlobFile, deleteLocalFile, getStorageBackend, readLocalBuffer, saveLocalBuffer, uploadBlobFile } from "@/lib/storage";
import type { ProcessedCover } from "@/lib/enrich/cover";

export interface StoredCover {
  hash: string;
  /** The storage reference: a key in local storage, a public Blob address otherwise. */
  url600: string;
  url120: string;
}

export async function storeCover(processed: ProcessedCover): Promise<StoredCover> {
  const key600 = `covers/${processed.hash}-600.jpg`;
  const key120 = `covers/${processed.hash}-120.jpg`;
  if (getStorageBackend() === "local") {
    await saveLocalBuffer(key600, processed.jpeg600);
    await saveLocalBuffer(key120, processed.jpeg120);
    return { hash: processed.hash, url600: key600, url120: key120 };
  }
  const [url600, url120] = await Promise.all([uploadBlobFile(key600, processed.jpeg600, "image/jpeg"), uploadBlobFile(key120, processed.jpeg120, "image/jpeg")]);
  return { hash: processed.hash, url600, url120 };
}

/** The bytes of a stored copy, or null when it is gone. */
export async function readCover(reference: string): Promise<Buffer | null> {
  try {
    if (getStorageBackend() === "local") return await readLocalBuffer(reference);
    const res = await fetch(reference, { signal: AbortSignal.timeout(15_000) });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** Deletes both copies (call only when no song refers to the hash any more). Best effort. */
export async function deleteCoverFiles(refs: { url600: string; url120: string }): Promise<void> {
  const remove = getStorageBackend() === "local" ? deleteLocalFile : deleteBlobFile;
  await Promise.allSettled([refs.url600, refs.url120].filter(Boolean).map((r) => remove(r)));
}
