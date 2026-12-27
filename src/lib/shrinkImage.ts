"use client";

import { MAX_IMAGE_BYTES } from "@/lib/feedbackImages";

const LONGEST_SIDE = 1800;

/**
 * Turns a picture the person picked or pasted into a JPEG data: URL small enough to send. Redrawing it also drops what a photo carries besides the
 * picture (where it was taken, the phone's details). Throws a message fit to show when the browser can't open the file.
 */
export async function shrinkImage(file: File): Promise<string> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("That file couldn't be opened as a picture. Try a screenshot, JPEG or PNG.");
  }
  try {
    let side = LONGEST_SIDE;
    for (const quality of [0.85, 0.7, 0.55]) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      ctx.fillStyle = "#fff"; // a see-through PNG would otherwise turn black as a JPEG
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/jpeg", quality);
      if ((url.length * 3) / 4 <= MAX_IMAGE_BYTES) return url;
      side = Math.round(side * 0.75);
    }
    throw new Error("That picture is too big to send. Try cropping it.");
  } finally {
    bitmap.close();
  }
}
