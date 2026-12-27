import { describe, expect, it } from "vitest";
import { decadeOf, detectVersionMarkers, formatYears, parseYearsJson, resolveYears, type ReleaseFact } from "./years";

const album = (year: number, title = "Album"): ReleaseFact => ({ year, primaryType: "Album", secondaryTypes: [], status: "Official", title, disambiguation: "" });

describe("version markers", () => {
  it("reads remaster, remix, edit and live markers", () => {
    expect(detectVersionMarkers("Song (Remastered 2011)")).toEqual([{ kind: "remaster", year: 2011, text: "Remastered 2011" }]);
    expect(detectVersionMarkers("Song - 2014 Remaster")[0]).toMatchObject({ kind: "remaster", year: 2014 });
    expect(detectVersionMarkers("Song (Club Mix)").map((m) => m.kind)).toContain("remix");
    expect(detectVersionMarkers("Song (Radio Edit)").map((m) => m.kind)).toContain("edit");
    expect(detectVersionMarkers("Song (Live at Wembley)").map((m) => m.kind)).toContain("live");
    expect(detectVersionMarkers("Song")).toEqual([]);
  });
});

describe("resolveYears", () => {
  it("a 1986 song remastered in 2014 stores both years, each in its kind", () => {
    const r = resolveYears({ title: "Song (Remastered 2014)", recordingFirstYear: 1986, releases: [album(1986), album(2014, "Album (2014 Remaster)")], fileYear: 2014 });
    expect(r.value).toEqual({ originalYear: 1986, extra: [{ year: 2014, kind: "remaster" }] });
    expect(r.conflict).toBeUndefined();
    expect(formatYears(r.value)).toBe("1986 / 2014 remaster");
  });

  it("a 1999 remix of a 1995 song stores 1995 as the original and 1999 as the remix", () => {
    const r = resolveYears({ title: "Song (Club Mix)", recordingFirstYear: 1999, remixOfYear: 1995, releases: [album(1999, "Remixes")] });
    expect(r.value).toEqual({ originalYear: 1995, extra: [{ year: 1999, kind: "remix" }] });
    expect(formatYears(r.value)).toBe("1995 / 1999 remix");
    expect(r.conflict).toBeUndefined();
  });

  it("sends a remix whose original is not known to review instead of guessing", () => {
    const r = resolveYears({ title: "Song (Remix)", recordingFirstYear: 2003 });
    expect(r.value.originalYear).toBeNull();
    expect(r.conflict).toBeTruthy();
  });

  it("a plain original shows just its year", () => {
    const r = resolveYears({ title: "Song", recordingFirstYear: 1986, releases: [album(1986)], fileYear: 1986 });
    expect(formatYears(r.value)).toBe("1986");
    expect(r.value.extra).toEqual([]);
  });

  it("takes the earliest studio release, not a compilation's earlier-looking year", () => {
    const comp: ReleaseFact = { year: 1980, primaryType: "Album", secondaryTypes: ["Compilation"], status: "Official", title: "Hits", disambiguation: "" };
    expect(resolveYears({ title: "Song", releases: [album(1986), comp] }).value.originalYear).toBe(1986);
  });

  it("explains a later file year from a compilation or a re-issue, and flags one nothing explains", () => {
    const comp: ReleaseFact = { year: 1999, primaryType: "Album", secondaryTypes: ["Compilation"], status: "Official", title: "Hits", disambiguation: "" };
    expect(resolveYears({ title: "Song", recordingFirstYear: 1986, releases: [album(1986), comp], fileYear: 1999 }).value.extra).toEqual([{ year: 1999, kind: "compilation" }]);
    const reissue: ReleaseFact = { ...album(2005, "Album (Deluxe Edition)") };
    expect(resolveYears({ title: "Song", recordingFirstYear: 1986, releases: [album(1986), reissue], fileYear: 2005 }).value.extra).toEqual([{ year: 2005, kind: "re-release" }]);
    const odd = resolveYears({ title: "Song", recordingFirstYear: 1986, releases: [album(1986)], fileYear: 2012 });
    expect(odd.conflict).toBeTruthy();
    expect(odd.value.originalYear).toBe(1986);
  });

  it("flags a live version rather than giving it the studio year silently", () => {
    expect(resolveYears({ title: "Song (Live)", recordingFirstYear: 1986 }).conflict).toBeTruthy();
  });
});

describe("decades and parsing", () => {
  it("groups a decade by the original year", () => {
    expect(decadeOf(1986)).toBe("1980s");
    expect(decadeOf(null)).toBeNull();
  });
  it("parses stored extra years safely", () => {
    expect(parseYearsJson('[{"year":2014,"kind":"remaster"},{"year":1,"kind":"x"}]')).toEqual([{ year: 2014, kind: "remaster" }]);
    expect(parseYearsJson("nope")).toEqual([]);
  });
});
