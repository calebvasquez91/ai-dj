import { describe, expect, it } from "vitest";
import { SONG_SYNC_DEFAULTS, parseSongSyncSettings } from "./songSyncSettings";

describe("parseSongSyncSettings", () => {
  it("defaults to Auto on", () => {
    expect(SONG_SYNC_DEFAULTS.auto).toBe(true);
    expect(parseSongSyncSettings(null)).toEqual({ auto: true, inserts: true });
  });

  it("keeps a saved choice either way", () => {
    expect(parseSongSyncSettings(JSON.stringify({ auto: false }))).toEqual({ auto: false, inserts: true });
    expect(parseSongSyncSettings(JSON.stringify({ auto: true }))).toEqual({ auto: true, inserts: true });
  });

  it("falls back to the default for anything unusable", () => {
    expect(parseSongSyncSettings("not json")).toEqual({ auto: true, inserts: true });
    expect(parseSongSyncSettings("42")).toEqual({ auto: true, inserts: true });
    expect(parseSongSyncSettings(JSON.stringify({ auto: "yes" }))).toEqual({ auto: true, inserts: true });
    expect(parseSongSyncSettings("null")).toEqual({ auto: true, inserts: true });
  });

  it("keeps the sound-insert switch, on unless it was switched off", () => {
    expect(SONG_SYNC_DEFAULTS.inserts).toBe(true);
    expect(parseSongSyncSettings(JSON.stringify({ inserts: false }))).toEqual({ auto: true, inserts: false });
    expect(parseSongSyncSettings(JSON.stringify({ inserts: 0 }))).toEqual({ auto: true, inserts: true });
  });
});
