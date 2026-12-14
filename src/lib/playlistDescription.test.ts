import { describe, expect, it } from "vitest";
import { describedTempo, describePlaylist, EMPTY_DESCRIPTION } from "@/lib/playlistDescription";
import type { GenreTag, Track } from "@/types/music";

const tag = (genre: string, subgenre?: string): GenreTag => ({ genre, subgenre, source: "musicbrainz", confidence: 0.9, updatedAt: 1 });
const song = (artist: string, title: string, genre: string | null = "Hip-Hop", year?: number): Track =>
  ({ id: `${artist}-${title}`, artist, title, durationSec: 200, addedAt: 0, source: "local", sourceUrl: "", genreTags: genre ? [tag(genre)] : [], year }) as Track;
const at = (bpm: number | null) => () => bpm;
const sentences = (text: string) => text.split(/(?<=\.)\s+(?=[A-Z])/);

describe("describePlaylist", () => {
  it("names the sound, the artists, the pace and the era in two sentences", () => {
    const tracks = [song("Drake", "One", "Hip-Hop", 2021), song("Drake", "Two", "Hip-Hop", 2023), song("SZA", "Three", "R&B", 2022), song("Cardi B", "Four", "Hip-Hop", 2024)];
    const text = describePlaylist(tracks, at(96));
    expect(text).toBe("Mostly Hip-Hop, built around Drake with SZA and Cardi B. It rides an easy mid-tempo groove around 95 BPM, mostly from the 2020s.");
    expect(sentences(text)).toHaveLength(2);
  });

  it("counts a song once however many edits of it there are, and skips record pools", () => {
    const tracks = [...["(Clean)", "(Dirty)", "(Remix)", "(Intro Clean)"].map((v) => song("Drake", `Hit ${v}`)), song("SZA", "A"), song("Feid", "B"), song("BPM Supreme", "Tool")];
    const text = describePlaylist(tracks, at(null));
    expect(text).toContain("Drake, SZA and Feid");
    expect(text).not.toContain("built around");
    expect(text).not.toContain("BPM Supreme");
  });

  it("describes a mixed list and a wide tempo range", () => {
    const tracks = [song("A", "1", "Pop", 1985), song("B", "2", "Latin", 2005), song("C", "3", "Hip-Hop", 2024), song("D", "4", "Rock", 1995)];
    const bpm = new Map([["A-1", 80], ["B-2", 100], ["C-3", 128], ["D-4", 126]]);
    const text = describePlaylist(tracks, (t) => bpm.get(t.id) ?? null);
    expect(text).toMatch(/^A mix of .+, with A, B and C\. The pace moves around, from about 80 to \d+ BPM, with songs from the 1980s to the 2000s\.$/);
  });

  it("says when a list is a holiday set", () => {
    const tracks = [song("Mariah Carey", "All I Want For Christmas Is You"), song("Saweetie", "Big Santa"), song("Gwen Stefani", "Jingle Bells", "Pop")];
    expect(describePlaylist(tracks, at(null))).toMatch(/^A holiday set: .+Mariah Carey/);
  });

  it("quotes a tempo only when it is tagged or confidently measured", () => {
    const plain = song("A", "x");
    expect(describedTempo(plain, { bpm: 120, bpmConfidence: 0.1, fallback: false })).toBeNull();
    expect(describedTempo(plain, { bpm: 104, bpmConfidence: 0.8, fallback: false })).toBe(104);
    expect(describedTempo(plain, { bpm: 120, bpmConfidence: 0.9, fallback: true })).toBeNull();
    expect(describedTempo({ ...plain, fileTags: { bpm: 96 } }, { bpm: 120, bpmConfidence: 0.1, fallback: false })).toBe(96);
  });

  it("counts the songs as listed, however many are versions of one", () => {
    const versions = ["(Clean)", "(Dirty)", "(Remix)"].map((v) => song("Drake", `Hit ${v}`, null));
    expect(describePlaylist(versions, at(null))).toContain("There are 3 songs to play through.");
  });

  it("keeps a slow tempo that the measurement confirms", () => {
    const tagged = { ...song("A", "x"), fileTags: { bpm: 75 } };
    expect(describedTempo(tagged, { bpm: 75, bpmConfidence: 0.9, fallback: false })).toBe(75);
    expect(describedTempo(tagged)).toBeNull();
    expect(describePlaylist([tagged], (t) => describedTempo(t, { bpm: 75, bpmConfidence: 0.9, fallback: false }))).toContain("laid-back, around 75 BPM");
  });

  it("uses the version of a song that is tagged, whichever comes last", () => {
    const tracks = [song("Drake", "Hit", "Hip-Hop", 2021), song("Drake", "Hit (DJ Edit)", null)];
    expect(describePlaylist(tracks, at(null))).toBe("Mostly Hip-Hop, with Drake. The songs are mostly from the 2020s.");
  });

  it("does not print a title that sits in the artist field", () => {
    expect(describePlaylist([song("Heads Will Roll (A-Trak Remix)", "x"), song("Rema", "y")], at(null))).not.toContain("Heads");
  });

  it("calls a list of songs tagged only as holiday music a holiday set", () => {
    const tracks = [song("Michael Buble", "Blue Christmas", "Holiday"), song("Amy Grant", "Winter Wonderland", "Holiday")];
    expect(describePlaylist(tracks, at(null))).toMatch(/^A holiday set, with Michael Buble and Amy Grant\./);
  });

  it("still gives two sentences when nothing is known about the songs, and for an empty list", () => {
    const text = describePlaylist([song("Unknown Artist", "x", null)], at(null));
    expect(text).toBe("A mix of songs. There is one song to play through.");
    expect(sentences(text)).toHaveLength(2);
    expect(sentences(describePlaylist([], at(null)))).toHaveLength(2);
    expect(describePlaylist([], at(null))).toBe(EMPTY_DESCRIPTION);
  });
});
