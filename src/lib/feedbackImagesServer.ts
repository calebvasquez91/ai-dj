// Server-only. Where feedback screenshots are kept (Vercel Blob, or ./uploads in local dev) and how they are read back. A blob's address is
// public to anyone who has it, so it never leaves the server: the owner's inbox and the fix bot both get the picture through a route that checks who is asking.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { jsonError } from "@/lib/apiRoute";
import { IMAGE_EXT, readImagesJson, type ImageType, type StoredImage } from "@/lib/feedbackImages";
import { prisma } from "@/lib/prisma";
import { deleteBlobFile, deleteLocalFile, getStorageBackend, localFilePath, saveLocalFile, uploadBlobFile } from "@/lib/storage";

export async function deleteFeedbackImages(images: StoredImage[]): Promise<void> {
  const remove = getStorageBackend() === "blob" ? deleteBlobFile : deleteLocalFile;
  const results = await Promise.allSettled(images.map((i) => remove(i.key)));
  if (results.some((r) => r.status === "rejected")) console.warn("[feedback] a screenshot could not be deleted");
}

/** Saves every picture, or none: on a failure the ones already saved are removed and it throws. */
export async function saveFeedbackImages(images: { type: ImageType; data: Buffer }[]): Promise<StoredImage[]> {
  const blob = getStorageBackend() === "blob";
  const results = await Promise.allSettled(
    images.map(async ({ type, data }): Promise<StoredImage> => {
      const name = `${randomUUID()}.${IMAGE_EXT[type]}`;
      const key = blob
        ? await uploadBlobFile(`feedback/${name}`, data, type)
        : await saveLocalFile(`feedback-${name}`, new File([new Uint8Array(data)], name, { type }));
      return { key, type };
    }),
  );
  const saved = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  const failed = results.find((r) => r.status === "rejected");
  if (failed) {
    await deleteFeedbackImages(saved);
    throw failed.reason;
  }
  return saved;
}

/** One of a submission's screenshots as a response (`index` from 0), or a 404. The caller has already checked who is asking. */
export async function feedbackImageResponse(feedbackId: string, index: string): Promise<Response> {
  const detail = await prisma.feedbackDetail.findUnique({ where: { feedbackId }, select: { imagesJson: true } });
  const image = /^\d$/.test(index) ? readImagesJson(detail?.imagesJson)[Number(index)] : undefined;
  if (!image) return jsonError(404, "Not found.");
  let body: ArrayBuffer | Uint8Array<ArrayBuffer>;
  if (getStorageBackend() === "blob") {
    const res = await fetch(image.key, { cache: "no-store" });
    if (!res.ok) return jsonError(404, "That screenshot is gone.");
    body = await res.arrayBuffer();
  } else {
    body = new Uint8Array(await readFile(localFilePath(image.key)));
  }
  return new Response(body, {
    headers: {
      "Content-Type": image.type,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
