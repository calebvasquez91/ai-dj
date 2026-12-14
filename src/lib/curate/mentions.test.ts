import { describe, expect, it } from "vitest";
import { findMentions } from "@/lib/curate/mentions";
import type { Track } from "@/types/music";

const by = (artist: string, n = 1): Track[] => Array.from({ length: n }, (_, i) => ({ id: `${artist}-${i}`, title: `Song ${i}`, artist, durationSec: 200, addedAt: 0, source: "local" }) as Track);

const library = [
  ...by("Sabrina Carpenter", 8),
  ...by("Pitbull ft DJ Flict & Sabrina"),
  ...by("The Weeknd", 3),
  ...by("Drake", 3),
  ...by("Future", 2),
  ...by("Smooth"),
  ...by("Jay-Z ft Beyoncé"),
  ...by("Chill"),
];
const lists = [
  { name: "Nashville Party", trackIds: [] },
  { name: "Mysta Crooks: Dancehall Selections", trackIds: [] },
  { name: "Latin Pop", trackIds: [] },
  { name: "Pop", trackIds: [] },
];
const find = (text: string) => findMentions(text, library, lists);

describe("findMentions", () => {
  it("finds a named artist, whatever the casing, and leaves the rest of the request", () => {
    const m = find("I want to create a playlist with sabrina carpenter");
    expect(m.artists).toEqual(["Sabrina Carpenter"]);
    expect(m.artistOnly).toBe(false);
    expect(m.rest).toBe("I want to create a playlist with");
  });

  it("reads a first name alone as the much better known artist it starts", () => {
    expect(find("some sabrina songs").artists).toEqual(["Sabrina Carpenter"]);
  });

  it("finds several artists, without their leading 'the', accents or punctuation", () => {
    expect(find("weeknd and beyonce and jay z").artists.sort()).toEqual(["Beyoncé", "Jay-Z", "The Weeknd"]);
  });

  it("knows when only that artist is wanted", () => {
    expect(find("only drake").artistOnly).toBe(true);
    expect(find("just drake songs").artistOnly).toBe(true);
    expect(find("drake, clean only").artistOnly).toBe(false);
  });

  it("takes an ordinary word as a name only when the wording says so", () => {
    expect(find("smooth r&b for the future").artists).toEqual([]);
    expect(find("something like smooth r&b").artists).toEqual([]);
    expect(find("chill house").artists).toEqual([]);
    expect(find("songs by smooth").artists).toEqual(["Smooth"]);
    expect(find("something like Future").artists).toEqual(["Future"]);
  });

  it("finds a playlist named as the model, by either side of a colon, and not a genre-named one", () => {
    expect(find("something like nashville party")).toMatchObject({ like: "Nashville Party", rest: "something like" });
    expect(find("give me dancehall selections").like).toBe("Mysta Crooks: Dancehall Selections");
    expect(find("latin pop for a road trip").like).toBeNull();
    expect(find("pop hits").like).toBeNull();
  });

  it("finds nothing in a request that names nobody", () => {
    expect(find("90s r&b for a workout")).toEqual({ artists: [], artistOnly: false, excluded: [], like: null, rest: "90s r&b for a workout" });
  });
});
