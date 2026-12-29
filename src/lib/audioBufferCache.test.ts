import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { audioBytes, AudioBufferCache, COMPUTER_AUDIO_BUDGET_BYTES, PHONE_AUDIO_BUDGET_BYTES } from "./audioBufferCache";

const song = (seconds: number) => ({ length: seconds * 44_100, numberOfChannels: 2 });

describe("decoded audio kept by the deck stage", () => {
  it("counts four bytes for every sample of every channel", () => {
    expect(audioBytes(song(240))).toBe(240 * 44_100 * 2 * 4);
  });

  it("does not grow song after song", () => {
    const cache = new AudioBufferCache(() => PHONE_AUDIO_BUDGET_BYTES);
    for (let i = 0; i < 30; i++) cache.set(`song-${i}`, song(240));
    expect(cache.bytes).toBeLessThanOrEqual(PHONE_AUDIO_BUDGET_BYTES);
    expect(cache.get("song-29")).toBeDefined();
    expect(cache.get("song-28")).toBeDefined(); // the playing and the next song both fit on a phone
    expect(cache.get("song-0")).toBeUndefined();
  });

  it("drops the one used longest ago, not the one added first", () => {
    const cache = new AudioBufferCache(() => audioBytes(song(10)) * 2);
    cache.set("a", song(10));
    cache.set("b", song(10));
    cache.get("a");
    cache.set("c", song(10));
    expect(cache.get("a")).toBeDefined();
    expect(cache.get("b")).toBeUndefined();
  });

  it("keeps the newest even when it is bigger than the whole allowance, and forgets on request", () => {
    const cache = new AudioBufferCache(() => 1);
    cache.set("a", song(10));
    cache.set("long", song(600));
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("long")).toBeDefined();
    cache.delete("long");
    expect(cache.bytes).toBe(0);
  });

  it("is what the deck stage uses", () => {
    const stage = readFileSync(new URL("../components/DualDeckStage.tsx", import.meta.url), "utf-8");
    expect(stage).toContain("new AudioBufferCache<AudioBuffer>()");
    expect(stage).not.toContain("mashupBufferCacheRef.current[");
    expect(PHONE_AUDIO_BUDGET_BYTES).toBeLessThan(COMPUTER_AUDIO_BUDGET_BYTES);
  });
});
