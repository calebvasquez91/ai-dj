import { describe, expect, it } from "vitest";
import { bigCoverSrc, listCoverSrc, lockScreenArtwork } from "./coverArt";
import { coverFields } from "./enrich/coverMap";
import { DEFAULT_WAVEFORM, waveformColors, type WaveformColors } from "./waveformColors";
import { coverPath } from "./enrich/cover";

const HASH = "a".repeat(64);
const withArt = { thumbnailUrl: "/api/covers/h/120", coverUrl: "/api/covers/h/600" };

describe("what a song shows as its cover", () => {
  it("rows, grids, the queue, search and mosaics use the 120 px picture; Now Playing uses the 600 px one", () => {
    expect(listCoverSrc(withArt)).toBe("/api/covers/h/120");
    expect(bigCoverSrc(withArt)).toBe("/api/covers/h/600");
  });
  it("a song with no art gets undefined everywhere, so the gradient and first letter show", () => {
    expect(listCoverSrc({})).toBeUndefined();
    expect(bigCoverSrc({})).toBeUndefined();
    expect(listCoverSrc(null)).toBeUndefined();
    expect(lockScreenArtwork({})).toBeNull();
    expect(lockScreenArtwork(null)).toBeNull();
  });
  it("Now Playing falls back to the list picture when only that exists", () => {
    expect(bigCoverSrc({ thumbnailUrl: "/t" })).toBe("/t");
  });
  it("the lock screen gets both sizes for a song with art", () => {
    const art = lockScreenArtwork(withArt)!;
    expect(art.map((a) => a.sizes)).toEqual(["600x600", "120x120"]);
    expect(art[0].src).toBe("/api/covers/h/600");
  });
});

describe("the cover fields a song carries", () => {
  it("a song with a cover gets both sizes and where it came from; one without gets nothing", () => {
    const map = new Map([["t1", { hash: HASH, source: "embedded" }]]);
    expect(coverFields("t1", map)).toEqual({ thumbnailUrl: coverPath(HASH, 120), coverUrl: coverPath(HASH, 600), coverSource: "embedded" });
    expect(coverFields("t2", map)).toEqual({});
    expect(coverFields("t1", undefined)).toEqual({});
  });
  it("an unknown source is not passed on, and a cover with no hash counts as none", () => {
    expect(coverFields("t1", new Map([["t1", { hash: HASH, source: "weird" }]]))).not.toHaveProperty("coverSource");
    expect(coverFields("t1", new Map([["t1", { hash: "", source: "none" }]]))).toEqual({});
  });
});

describe("the waveform follows the cover only when there is one", () => {
  const fromArt: WaveformColors = { from: "#112233", to: "#445566" };
  it("uses the cover's colours when the song has art, the app's own when it has none", () => {
    expect(waveformColors({ playlist: null, coverPalette: fromArt })).toEqual(fromArt);
    expect(waveformColors({ playlist: null, coverPalette: null })).toEqual(DEFAULT_WAVEFORM);
  });
  it("a holiday theme keeps its own colours over the cover's", () => {
    const holiday = waveformColors({ playlist: { holidayTheme: "christmas" }, coverPalette: fromArt });
    expect(holiday).toEqual({ from: "#34d058", to: "#ff5c5c" });
  });
});
