import { describe, expect, it } from "vitest";
import { Jimp } from "jimp";
import { CoverError, MAX_COVER_PIXELS, MAX_COVER_SIDE, coverPath, imageSize, isCoverHash, processCover, sniffImageFormat } from "./cover";

async function picture(width: number, height: number, type: "image/png" | "image/jpeg" = "image/png"): Promise<Buffer> {
  const img = new Jimp({ width, height, color: 0xff3366ff });
  return Buffer.from(await img.getBuffer(type));
}

describe("cover images", () => {
  it("accepts a picture by its bytes, not its name", async () => {
    expect(sniffImageFormat(await picture(40, 40))).toBe("png");
    expect(sniffImageFormat(await picture(40, 40, "image/jpeg"))).toBe("jpeg");
    expect(sniffImageFormat(Buffer.from("<html>not a picture</html>"))).toBeNull();
    expect(sniffImageFormat(Buffer.from("RIFF....WEBPVP8 "))).toBeNull();
  });

  it("reads sizes from the header", async () => {
    expect(imageSize(await picture(90, 60), "png")).toEqual({ width: 90, height: 60 });
    expect(imageSize(await picture(90, 60, "image/jpeg"), "jpeg")).toEqual({ width: 90, height: 60 });
  });

  it("makes a 600 px copy and a 120 px square thumbnail, as JPEG, and names them by hash", async () => {
    const out = await processCover(await picture(1200, 900));
    const big = await Jimp.read(out.jpeg600);
    const thumb = await Jimp.read(out.jpeg120);
    expect(Math.max(big.width, big.height)).toBe(600);
    expect(big.width / big.height).toBeCloseTo(1200 / 900, 1);
    expect([thumb.width, thumb.height]).toEqual([120, 120]);
    expect(sniffImageFormat(out.jpeg600)).toBe("jpeg");
    expect(isCoverHash(out.hash)).toBe(true);
    expect(coverPath(out.hash, 120)).toBe(`/api/covers/${out.hash}/120`);
  });

  it("does not enlarge a small picture, and strips metadata by re-encoding", async () => {
    const out = await processCover(await picture(300, 300));
    const big = await Jimp.read(out.jpeg600);
    expect([big.width, big.height]).toEqual([300, 300]);
    // A JPEG with an EXIF/APP1 segment loses it.
    const withExif = Buffer.concat([out.jpeg600.subarray(0, 2), Buffer.from([0xff, 0xe1, 0x00, 0x0a, 0x45, 0x78, 0x69, 0x66, 0, 0, 1, 2]), out.jpeg600.subarray(2)]);
    const again = await processCover(withExif);
    expect(again.jpeg600.includes(Buffer.from("Exif"))).toBe(false);
  });

  it("gives the same hash for the same picture, so an album shares one stored image", async () => {
    const a = await processCover(await picture(700, 700));
    const b = await processCover(await picture(700, 700));
    expect(a.hash).toBe(b.hash);
  });

  it("refuses a file that is not a picture, an empty one, a tiny one and a huge one", async () => {
    await expect(processCover(Buffer.from("hello"))).rejects.toBeInstanceOf(CoverError);
    await expect(processCover(Buffer.alloc(0))).rejects.toBeInstanceOf(CoverError);
    await expect(processCover(await picture(8, 8))).rejects.toThrow(/too small/);
    // A PNG header that claims 20000 x 20000: refused before any decoding is attempted.
    const fake = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]), Buffer.from([0, 0, 0x4e, 0x20, 0, 0, 0x4e, 0x20]), Buffer.alloc(20)]);
    await expect(processCover(fake)).rejects.toThrow(/larger than/);
  });

  it("refuses a picture with too many pixels in all, even when no side is over the limit", async () => {
    const dim = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    // As wide as allowed, and tall enough that no side is over the limit but the pixels are.
    const width = MAX_COVER_SIDE;
    const height = Math.floor(MAX_COVER_PIXELS / width) + 1;
    const header = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...dim(width), ...dim(height)];
    expect(width * height).toBeGreaterThan(MAX_COVER_PIXELS);
    await expect(processCover(Buffer.concat([Buffer.from(header), Buffer.alloc(20)]))).rejects.toThrow(/too many pixels/);
  });
});
