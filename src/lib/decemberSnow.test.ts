import { describe, expect, it } from "vitest";
import { DECEMBER_SNOW, isSnowSeason } from "./decemberSnow";

describe("isSnowSeason", () => {
  it("covers all of December in local time, first minute to last", () => {
    expect(isSnowSeason(new Date(2026, 11, 1, 0, 0, 0))).toBe(true);
    expect(isSnowSeason(new Date(2026, 11, 25))).toBe(true);
    expect(isSnowSeason(new Date(2026, 11, 31, 23, 59, 59))).toBe(true);
  });
  it("is off the minute before and after, and in every other month", () => {
    expect(isSnowSeason(new Date(2026, 10, 30, 23, 59, 59))).toBe(false);
    expect(isSnowSeason(new Date(2027, 0, 1, 0, 0, 0))).toBe(false);
    for (let month = 0; month < 11; month++) expect(isSnowSeason(new Date(2026, month, 15)), `month ${month}`).toBe(false);
  });
});

describe("DECEMBER_SNOW", () => {
  it("is falling snowflakes in both app themes, with no white flakes on the light one", () => {
    for (const theme of ["dark", "light"] as const) {
      expect(DECEMBER_SNOW[theme].particles).toMatchObject({ shape: "snowflake", motion: "fall" });
    }
    expect(DECEMBER_SNOW.dark.particles.colors).toContain("#ffffff");
    expect(DECEMBER_SNOW.light.particles.colors).not.toContain("#ffffff");
  });
});
