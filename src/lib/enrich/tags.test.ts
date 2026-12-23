import { describe, expect, it } from "vitest";
import { GENRES } from "@/lib/genres";
import { MOOD_VOCAB, chooseLocally, isMoodWord, isTagWord, mergeTags, moodFitsAudio, sortCandidates, toMoodWord, toTagWord, validateTagChoice, subgenreWords } from "./tags";
import { MAX_TAGS, type RawTag } from "./types";

const raw = (name: string, weight: number, source: RawTag["source"] = "lastfm-track"): RawTag => ({ name, weight, source });

describe("tag words", () => {
  it("collapses a label to one lowercase word", () => {
    expect(toTagWord("Hip-Hop")).toBe("hiphop");
    expect(toTagWord("Deep House")).toBe("deephouse");
    expect(toTagWord("Boom Bap")).toBe("boombap");
    expect(toTagWord("R&B")).toBe("rnb");
    expect(toTagWord("Synth-Pop")).toBe("synthpop");
  });

  it("refuses what is not one word of letters: years, phrases, empties", () => {
    for (const bad of ["1986", "80s", "seen live", "deep house", "hip-hop", "", "a", "Trap", "x".repeat(30)]) expect(isTagWord(bad)).toBe(false);
    expect(isTagWord("trap")).toBe(true);
  });

  it("makes a valid word from every subgenre and genre label of the taxonomy", () => {
    for (const g of GENRES) {
      expect(isTagWord(toTagWord(g.label)), g.label).toBe(true);
      for (const s of g.subgenres) expect(isTagWord(toTagWord(s.label)), s.label).toBe(true);
    }
    expect(subgenreWords().length).toBeGreaterThan(50);
  });

  it("keeps the mood vocabulary to single lowercase words", () => {
    expect(MOOD_VOCAB).toContain("energetic");
    for (const m of MOOD_VOCAB) expect(isTagWord(m), m).toBe(true);
  });

  it("maps other tags onto the vocabulary and drops occasions", () => {
    expect(toMoodWord("upbeat")).toBe("energetic");
    expect(toMoodWord("Melancholy")).toBe("sad");
    expect(toMoodWord("feel good")).toBe("happy");
    expect(toMoodWord("anthem")).toBe("anthemic");
    expect(toMoodWord("workout")).toBeNull();
    expect(toMoodWord("seen live")).toBeNull();
    expect(isMoodWord("hype")).toBe(true);
  });
});

describe("sortCandidates", () => {
  it("sorts raw tags into moods and subgenres and drops noise", () => {
    const { moods, subgenres } = sortCandidates([
      raw("trap", 100), raw("uk drill", 60), raw("synth pop", 40), raw("hip-hop", 90),
      raw("chill", 80), raw("melancholy", 50),
      raw("seen live", 100), raw("favorite", 90), raw("1986", 70), raw("80s", 70), raw("female vocalists", 60), raw("Drake", 50),
    ]);
    const all = [...moods, ...subgenres].map((c) => c.word);
    expect(all).not.toContain("seenlive");
    expect(all).not.toContain("favorite");
    expect(all.some((w) => /\d/.test(w))).toBe(false);
    expect(moods.map((m) => m.word)).toEqual(expect.arrayContaining(["chill", "sad"]));
    expect(subgenres.map((s) => s.word)).toEqual(expect.arrayContaining(["trap", "drill", "synthpop"]));
    expect(subgenres.every((s) => isTagWord(s.word))).toBe(true);
  });

  it("drops subgenres of other genres when the song's genre is known", () => {
    const { subgenres } = sortCandidates([raw("trap", 80), raw("deep house", 90)], { genre: "Hip-Hop" });
    expect(subgenres.map((s) => s.word)).toContain("trap");
    expect(subgenres.map((s) => s.word)).not.toContain("deephouse");
  });
});

describe("energy sanity check", () => {
  it("never calls a 70 BPM low-energy ballad hype", () => {
    for (const mood of ["hype", "energetic", "aggressive", "bouncy", "anthemic"]) expect(moodFitsAudio(mood, { bpm: 70, energy: 0.2 })).toBe(false);
    expect(moodFitsAudio("sad", { bpm: 70, energy: 0.2 })).toBe(true);
    expect(moodFitsAudio("chill", { bpm: 70, energy: 0.2 })).toBe(true);
  });

  it("keeps a fast loud song out of the calm moods, and judges nothing it did not measure", () => {
    expect(moodFitsAudio("chill", { bpm: 150, energy: 0.8 })).toBe(false);
    expect(moodFitsAudio("hype", { bpm: 150, energy: 0.8 })).toBe(true);
    expect(moodFitsAudio("hype", { bpm: null, energy: null })).toBe(true);
  });

  it("applies it to the model's choice and to the local one", () => {
    const audio = { bpm: 70, energy: 0.2 };
    expect(validateTagChoice({ moods: ["hype", "sad", "melodic"], subgenres: [] }, new Set(), audio).moods).toEqual(["sad", "melodic"]);
    const local = chooseLocally({ moods: [{ word: "hype", score: 3 }, { word: "sad", score: 2 }], subgenres: [] }, audio);
    expect(local.moods).toEqual(["sad"]);
  });
});

describe("validateTagChoice", () => {
  const allowed = new Set(["trap", "drill"]);
  it("takes moods only from the vocabulary and subgenres only from the allowed words, and trims the counts", () => {
    const out = validateTagChoice(
      { moods: ["Chill", "made up", "sad", "dark", "happy", "dreamy", "smooth", "soulful", "mellow"], subgenres: ["trap", "Drill", "deephouse", "not a word", 5] },
      allowed,
      { bpm: null, energy: null }
    );
    expect(out.moods.length).toBeLessThanOrEqual(6);
    expect(out.moods.every(isMoodWord)).toBe(true);
    expect(out.subgenres).toEqual(["trap", "drill"]);
  });
  it("accepts nothing from garbage", () => {
    expect(validateTagChoice(null, allowed, { bpm: null, energy: null })).toEqual({ moods: [], subgenres: [] });
    expect(validateTagChoice({ moods: "chill", subgenres: {} }, allowed, { bpm: null, energy: null })).toEqual({ moods: [], subgenres: [] });
  });
});

describe("mergeTags", () => {
  it("preserves what is there, appends new tags, de-duplicates and writes only single lowercase words", () => {
    const { tags, added } = mergeTags(["Halloween", "My Playlist"], ["chill", "CHILL", "halloween", "Trap", "hip-hop", "seen live", "1986", "sad"]);
    expect(tags.slice(0, 2)).toEqual(["Halloween", "My Playlist"]);
    expect(added).toEqual(["chill", "trap", "sad"]);
    expect(new Set(tags.map((t) => t.toLowerCase())).size).toBe(tags.length);
  });

  it("caps the list at 12 and adds nothing to a list that is already full", () => {
    const many = Array.from({ length: 10 }, (_, i) => "tag" + "abcdefghij"[i]);
    const out = mergeTags(many, ["chill", "sad", "dark", "happy", "dreamy"]);
    expect(out.tags).toHaveLength(MAX_TAGS);
    expect(out.added).toEqual(["chill", "sad"]);
    const full = Array.from({ length: 14 }, (_, i) => "x" + "abcdefghijklmn"[i]);
    expect(mergeTags(full, ["chill"])).toEqual({ tags: full, added: [] });
  });

  it("every tag it adds is a valid word", () => {
    const { added } = mergeTags([], ["ok", "fine", "two words", "x-y", "z", "good", "UPPER", "caf\u00e9"]);
    expect(added.every((t) => isTagWord(t))).toBe(true);
  });
});
