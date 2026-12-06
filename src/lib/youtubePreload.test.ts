import { describe, expect, it } from "vitest";
import { YT_CROSSFADE_SEC, YT_LOAD_LEAD_SEC, youtubePreloadAction } from "./youtubePreload";

const at = (over: Partial<Parameters<typeof youtubePreloadAction>[0]> = {}) =>
  youtubePreloadAction({ loadedAheadId: null, nextVideoId: "next", isPlaying: true, remainingSec: YT_CROSSFADE_SEC + YT_LOAD_LEAD_SEC, ...over });

describe("youtubePreloadAction", () => {
  it("loads the next video a few seconds before the fade", () => {
    expect(at()).toBe("load");
    expect(at({ remainingSec: YT_CROSSFADE_SEC + 0.1 })).toBe("load");
    expect(at({ remainingSec: YT_CROSSFADE_SEC + YT_LOAD_LEAD_SEC + 0.1 })).toBe("keep");
  });

  it("leaves it to the fade once the fade window is reached", () => {
    expect(at({ remainingSec: YT_CROSSFADE_SEC })).toBe("keep");
    expect(at({ loadedAheadId: "next", remainingSec: 1 })).toBe("keep");
  });

  it("loads nothing while paused, or when what comes next is not a YouTube video", () => {
    expect(at({ isPlaying: false })).toBe("keep");
    expect(at({ nextVideoId: null })).toBe("keep");
  });

  it("drops what was loaded ahead when it is paused, no longer next, or sought away from", () => {
    expect(at({ loadedAheadId: "next", isPlaying: false })).toBe("drop");
    expect(at({ loadedAheadId: "next", nextVideoId: "another" })).toBe("drop");
    expect(at({ loadedAheadId: "next", nextVideoId: null })).toBe("drop");
    expect(at({ loadedAheadId: "next", remainingSec: 60 })).toBe("drop");
  });

  it("keeps it while the position only jitters around the load point", () => {
    expect(at({ loadedAheadId: "next", remainingSec: YT_CROSSFADE_SEC + YT_LOAD_LEAD_SEC + 0.5 })).toBe("keep");
  });
});
