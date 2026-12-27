import { describe, expect, it } from "vitest";
import { parseEditedValue, parseYearText } from "./edit";
import { parseEnrichRequest } from "./request";
import { formatYears } from "./years";

describe("typed values", () => {
  it("parses the years display format both ways", () => {
    expect(parseYearText("1986")).toEqual({ originalYear: 1986, extra: [] });
    const v = parseYearText("1995 / 1999 remix");
    expect(v).toEqual({ originalYear: 1995, extra: [{ year: 1999, kind: "remix" }] });
    expect(formatYears(v!)).toBe("1995 / 1999 remix");
    expect(parseYearText("86")).toBeNull();
    expect(parseYearText("1986 / 2014 reissue")).toBeNull();
    expect(parseYearText("3000")).toBeNull();
  });

  it("checks each field", () => {
    expect(parseEditedValue("album", "  The Album ")).toEqual({ ok: true, value: "The Album" });
    expect(parseEditedValue("album", "   ").ok).toBe(false);
    expect(parseEditedValue("trackNumber", "3")).toEqual({ ok: true, value: 3 });
    expect(parseEditedValue("trackNumber", "0").ok).toBe(false);
    expect(parseEditedValue("tags", "Hip-Hop, deep-house 1986 chill chill")).toEqual({ ok: true, value: ["hiphop", "deephouse", "chill"] });
    expect(parseEditedValue("tags", "1986 !!").ok).toBe(false);
  });

  it("will not edit a genre or a cover", () => {
    expect(parseEditedValue("genre", "Pop").ok).toBe(false);
    expect(parseEditedValue("cover", "x").ok).toBe(false);
  });
});

describe("the run request", () => {
  it("defaults to a dry run", () => {
    expect(parseEnrichRequest({ scope: "missing-only" })).toEqual({ ok: true, scope: "missing-only", dryRun: true });
    expect(parseEnrichRequest({ scope: "all", dryRun: false })).toMatchObject({ dryRun: false });
  });
  it("needs a playlist or songs for those scopes, and refuses nonsense", () => {
    expect(parseEnrichRequest({ scope: "playlist" }).ok).toBe(false);
    expect(parseEnrichRequest({ scope: "selected", trackIds: [] }).ok).toBe(false);
    expect(parseEnrichRequest({ scope: "selected", trackIds: ["a", "a", "b"] })).toMatchObject({ trackIds: ["a", "b"] });
    expect(parseEnrichRequest({ scope: "everything" }).ok).toBe(false);
    expect(parseEnrichRequest({ scope: "all", dryRun: "yes" }).ok).toBe(false);
    expect(parseEnrichRequest(null).ok).toBe(false);
  });
});
