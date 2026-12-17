import { describe, expect, it } from "vitest";
import { FX_CATEGORIES } from "./fxApi";
import { FX_CATEGORY_LIST, FX_DEFAULT_PAGE_SIZE, fxEditProblem, fxOrderBy, fxWhere, formatFxLength, lockedWhere, parseFxQuery, parseList, toFxRow, untaggedWhere, type FxSelected } from "./adminFx";

const parse = (qs: string) => parseFxQuery(new URLSearchParams(qs));

describe("parseFxQuery", () => {
  it("reads a good query as it is", () => {
    expect(parse("q=scratch&page=3&pageSize=100&sort=bpm&dir=desc&category=loop&filter=locked")).toEqual({
      q: "scratch",
      page: 3,
      pageSize: 100,
      sort: "bpm",
      dir: "desc",
      category: "loop",
      filter: "locked",
    });
  });

  it("falls back to something safe for anything it does not know", () => {
    expect(parse("page=-4&pageSize=7&sort=password&dir=sideways&category=drop%20table&filter=x")).toEqual({
      q: "",
      page: 1,
      pageSize: FX_DEFAULT_PAGE_SIZE,
      sort: "name",
      dir: "asc",
      category: null,
      filter: "all",
    });
  });
});

describe("fxWhere", () => {
  it("is empty for no search, category or filter", () => {
    expect(fxWhere({ q: "", category: null, filter: "all" })).toEqual({});
  });

  it("makes every word match something about the sound", () => {
    const where = fxWhere({ q: "scratch 95", category: null, filter: "all" });
    const words = where.AND as unknown[];
    expect(words).toHaveLength(2);
    expect(JSON.stringify(words[0])).toContain('"name":{"contains":"scratch"');
    expect(JSON.stringify(words[0])).toContain("tagsJson");
    // A number also matches a BPM to within half a beat.
    expect(JSON.stringify(words[1])).toContain('"bpm":{"gte":94.5,"lte":95.5}');
  });

  it("leaves the JSON columns out for a word made of the JSON's own punctuation", () => {
    const text = JSON.stringify(fxWhere({ q: '"', category: null, filter: "all" }));
    expect(text).not.toContain("tagsJson");
    expect(text).not.toContain("playlistAffinityJson");
    expect(text).toContain("fileName");
  });

  it("adds the category and the filters", () => {
    const where = fxWhere({ q: "", category: "riser" as never, filter: "locked" });
    expect(where.AND).toEqual([{ category: "riser" }, lockedWhere]);
    expect(fxWhere({ q: "", category: null, filter: "untagged" }).AND).toEqual([untaggedWhere]);
  });

  it("counts an empty list, and a missing one, as nothing", () => {
    expect(untaggedWhere).toEqual({ tagsJson: { in: ["[]", ""] } });
    expect(lockedWhere).toEqual({ NOT: { playlistAffinityJson: { in: ["[]", ""] } } });
  });
});

describe("fxOrderBy", () => {
  it("always ends in the id, so pages never repeat or skip a sound", () => {
    for (const sort of ["name", "category", "duration", "bpm", "key", "added"] as const) {
      expect(fxOrderBy(sort, "asc").at(-1)).toEqual({ id: "asc" });
    }
  });

  it("puts sounds with no BPM or key last", () => {
    expect(fxOrderBy("bpm", "desc")[0]).toEqual({ bpm: { sort: "desc", nulls: "last" } });
    expect(fxOrderBy("key", "asc")[0]).toEqual({ key: { sort: "asc", nulls: "last" } });
  });
});

describe("parseList", () => {
  it("reads a list of strings and is empty for anything else", () => {
    expect(parseList('["spooky","halloween"]')).toEqual(["spooky", "halloween"]);
    expect(parseList('["a",3,null]')).toEqual(["a"]);
    expect(parseList("not json")).toEqual([]);
    expect(parseList('{"a":1}')).toEqual([]);
    expect(parseList("")).toEqual([]);
    expect(parseList(null)).toEqual([]);
  });
});

const selected = (extra: Partial<FxSelected> = {}): FxSelected => ({
  id: "fx1",
  name: "riser_01",
  fileName: "riser_01.wav",
  storageKey: "https://x.blob.vercel-storage.com/riser_01.wav",
  mimeType: "audio/wav",
  category: "transition",
  durationSec: 8.1,
  bpm: null,
  key: null,
  tagsJson: '["Splice FX","Transitions"]',
  playlistAffinityJson: "[]",
  createdAt: new Date("2026-12-09T20:06:00Z"),
  user: { email: "a@example.com" },
  ...extra,
});

describe("toFxRow", () => {
  it("shapes a sound for the table", () => {
    expect(toFxRow(selected(), "https://x/y.wav")).toEqual({
      id: "fx1",
      name: "riser_01",
      fileName: "riser_01.wav",
      sourceUrl: "https://x/y.wav",
      mimeType: "audio/wav",
      category: "transition",
      durationSec: 8.1,
      bpm: null,
      key: null,
      tags: ["Splice FX", "Transitions"],
      playlistAffinity: [],
      addedBy: "a@example.com",
      addedAt: Date.parse("2026-12-09T20:06:00Z"),
    });
  });

  it("shows an unknown category as an effect, a broken tag list as empty, and a missing account as null", () => {
    const row = toFxRow(selected({ category: "weird", tagsJson: "oops", user: null as never }), "u");
    expect(row.category).toBe("effect");
    expect(row.tags).toEqual([]);
    expect(row.addedBy).toBeNull();
  });
});

describe("FX_CATEGORY_LIST", () => {
  it("is the server's list of kinds, so a new kind cannot go missing from the table", () => {
    expect([...FX_CATEGORY_LIST]).toEqual(FX_CATEGORIES);
  });
});

describe("fxEditProblem", () => {
  it("accepts what the server keeps whole", () => {
    expect(fxEditProblem("name", "riser")).toBeNull();
    expect(fxEditProblem("key", "")).toBeNull();
    expect(fxEditProblem("key", "A minor")).toBeNull();
    expect(fxEditProblem("list", "")).toBeNull();
    expect(fxEditProblem("list", "spooky, halloween")).toBeNull();
  });

  it("refuses what the server would quietly cut", () => {
    expect(fxEditProblem("name", "   ")).toMatch(/needs a name/);
    expect(fxEditProblem("name", "x".repeat(121))).toMatch(/120/);
    expect(fxEditProblem("key", "x".repeat(17))).toMatch(/16/);
    expect(fxEditProblem("list", "ok, " + "y".repeat(65))).toMatch(/64/);
    expect(fxEditProblem("list", Array.from({ length: 31 }, (_, i) => `t${i}`).join(", "))).toMatch(/30/);
  });

  it("counts the same tag in a different case once, as the server does", () => {
    expect(fxEditProblem("list", Array.from({ length: 30 }, (_, i) => `t${i}`).join(", ") + ", T0")).toBeNull();
  });
});

describe("formatFxLength", () => {
  it("shows short sounds in seconds and long ones as minutes", () => {
    expect(formatFxLength(0.34)).toBe("0.3 s");
    expect(formatFxLength(9.96)).toBe("10 s");
    expect(formatFxLength(66.7)).toBe("1:07");
    expect(formatFxLength(Number.NaN)).toBe("—");
  });
});
