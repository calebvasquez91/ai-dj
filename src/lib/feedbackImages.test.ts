import { describe, expect, it } from "vitest";
import { MAX_BODY_WITH_IMAGES, MAX_IMAGE_BYTES, parseImages, readImagesJson, sniffImage } from "@/lib/feedbackImages";

const url = (bytes: number[] | Buffer, type = "image/png") => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
const JPEG = [0xff, 0xd8, 0xff, 0xe0];

describe("feedback screenshots", () => {
  it("goes by the bytes, not by what the client says", () => {
    const parsed = parseImages([url(JPEG, "image/svg+xml")]);
    expect(parsed.ok && parsed.images[0].type).toBe("image/jpeg");
    expect(parseImages([url(Buffer.from("<svg onload=alert(1)>"), "image/png")]).ok).toBe(false);
    expect(sniffImage(Buffer.from("RIFF0000WEBP"))).toBe("image/webp");
    expect(sniffImage(Buffer.from("RIFF0000WAVE"))).toBeNull();
  });

  it("refuses too many, too big, and nonsense; none is fine", () => {
    expect(parseImages(undefined)).toEqual({ ok: true, images: [] });
    expect(parseImages(Array(4).fill(url(JPEG))).ok).toBe(false);
    expect(parseImages([url(Buffer.concat([Buffer.from(JPEG), Buffer.alloc(MAX_IMAGE_BYTES)]))]).ok).toBe(false);
    for (const bad of ["x", {}, [1], ["https://example.com/a.png"]]) expect(parseImages(bad).ok).toBe(false);
  });

  it("fits Vercel's 4.5 MB request limit", () => {
    expect(MAX_BODY_WITH_IMAGES).toBeLessThan(4_500_000);
  });

  it("reads back only a proper stored list", () => {
    expect(readImagesJson('[{"key":"a","type":"image/png"},{"key":1},{"key":"b","type":"text/html"},null]')).toEqual([{ key: "a", type: "image/png" }]);
    for (const bad of [null, "", "{", "{}"]) expect(readImagesJson(bad)).toEqual([]);
  });
});
