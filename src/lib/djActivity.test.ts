import { describe, expect, it } from "vitest";
import { ACTIVITY_DUPLICATE_MS, ACTIVITY_MAX, ageLabel, pushActivity, type ActivityEntry } from "./djActivity";

const entry = (id: number, atMs: number, kind: ActivityEntry["kind"] = "eq", text = `move ${id}`): ActivityEntry => ({ id, atMs, kind, text });

describe("pushActivity", () => {
  it("puts the newest entry first", () => {
    const list = pushActivity(pushActivity([], entry(1, 0)), entry(2, 5000));
    expect(list.map((e) => e.id)).toEqual([2, 1]);
  });
  it("keeps only the newest entries", () => {
    let list: ActivityEntry[] = [];
    for (let i = 0; i < ACTIVITY_MAX + 5; i++) list = pushActivity(list, entry(i, i * 10_000));
    expect(list).toHaveLength(ACTIVITY_MAX);
    expect(list[0].id).toBe(ACTIVITY_MAX + 4);
  });
  it("ignores a line that repeats the newest of its kind a moment later", () => {
    const first = pushActivity([], entry(1, 0, "stutter", "on the drop"));
    expect(pushActivity(first, entry(2, ACTIVITY_DUPLICATE_MS - 1, "stutter", "on the drop"))).toBe(first);
    expect(pushActivity(first, entry(3, ACTIVITY_DUPLICATE_MS, "stutter", "on the drop"))).toHaveLength(2);
  });
  it("keeps the same line of another kind, and a different line of the same kind", () => {
    const first = pushActivity([], entry(1, 0, "stutter", "on the drop"));
    expect(pushActivity(first, entry(2, 100, "scratch", "on the drop"))).toHaveLength(2);
    expect(pushActivity(first, entry(3, 100, "stutter", "on a build"))).toHaveLength(2);
  });
  it("drops an empty line", () => {
    expect(pushActivity([], entry(1, 0, "eq", "   "))).toEqual([]);
  });
});

describe("ageLabel", () => {
  it("reads naturally", () => {
    expect(ageLabel(0, 2000)).toBe("just now");
    expect(ageLabel(0, 12_000)).toBe("12 s ago");
    expect(ageLabel(0, 180_000)).toBe("3 min ago");
    expect(ageLabel(0, 7_300_000)).toBe("2 h ago");
    expect(ageLabel(5000, 1000)).toBe("just now");
  });
});
