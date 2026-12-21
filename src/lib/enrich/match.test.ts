import { describe, expect, it } from "vitest";
import { groupOf } from "./types";
import { nameSimilarity, scoreMatch } from "./match";

const track = { title: "Blinding Lights", artist: "The Weeknd", durationSec: 200 };

describe("scoreMatch", () => {
  it("is high for the same title, artist and length", () => {
    const s = scoreMatch(track, { title: "Blinding Lights", artists: ["The Weeknd"], lengthSec: 201, searchScore: 100 });
    expect(s).toBeGreaterThan(0.95);
    expect(groupOf(s)).toBe("high");
  });

  it("ignores case, accents and a (feat.) tail", () => {
    expect(scoreMatch({ ...track, title: "blinding lights (feat. X)" }, { title: "Blinding Lights", artists: ["The Weeknd"], lengthSec: 200, searchScore: 95 })).toBeGreaterThan(0.9);
  });

  it("keeps a length far off out of the high group", () => {
    const s = scoreMatch(track, { title: "Blinding Lights", artists: ["The Weeknd"], lengthSec: 260, searchScore: 100 });
    expect(groupOf(s)).not.toBe("high");
  });

  it("keeps a different version (a remix against the studio cut) out of the high group", () => {
    const s = scoreMatch(track, { title: "Blinding Lights (Remix)", artists: ["The Weeknd"], lengthSec: 200, searchScore: 100 });
    expect(groupOf(s)).not.toBe("high");
  });

  it("is low for another song", () => {
    expect(groupOf(scoreMatch(track, { title: "Starboy", artists: ["The Weeknd"], lengthSec: 230, searchScore: 60 }))).not.toBe("high");
    expect(scoreMatch(track, { title: "Something Else Entirely", artists: ["Nobody"], lengthSec: 90, searchScore: 10 })).toBeLessThan(0.5);
  });

  it("never gives a high match when the artist is unknown", () => {
    expect(scoreMatch({ ...track, artist: "Unknown Artist" }, { title: "Blinding Lights", artists: ["The Weeknd"], lengthSec: 200, searchScore: 100 })).toBeLessThan(0.8);
  });

  it("a title alone is low unless the length agrees, so a generic title does not pull in a stranger's song", () => {
    const noArtist = { title: "Untitled", artist: "", durationSec: 60 };
    expect(groupOf(scoreMatch(noArtist, { title: "Untitled", artists: ["someone"], lengthSec: null, searchScore: 100 }))).toBe("low");
    expect(groupOf(scoreMatch(noArtist, { title: "Untitled", artists: ["someone"], lengthSec: 240, searchScore: 100 }))).toBe("low");
    expect(groupOf(scoreMatch(noArtist, { title: "Untitled", artists: ["someone"], lengthSec: 61, searchScore: 100 }))).toBe("medium");
  });

  it("compares names word by word", () => {
    expect(nameSimilarity("Daft Punk", "daft punk")).toBe(1);
    expect(nameSimilarity("Daft Punk", "Daft")).toBe(0.5);
  });
});
