// The app-wide December snowfall: when it shows and how it looks. The drawing is components/HolidayParticles.tsx, shared with the playlist holiday themes.
import { HOLIDAY_THEMES, type HolidayTheme } from "@/lib/holidayThemes";
import type { Theme } from "@/lib/theme";

/** True from December 1st to 31st, by the person's own clock and time zone. */
export function isSnowSeason(now: Date = new Date()): boolean {
  return now.getMonth() === 11;
}

// White flakes cannot be seen on the light theme's near-white page, so it gets blue ones.
const FLAKE_COLORS: Record<Theme, readonly string[]> = {
  dark: ["#ffffff", "#e6f0ff", "#cfe3ff"],
  light: ["#7ba7d9", "#93b8e3", "#6a95c9"],
};

function snow(theme: Theme): HolidayTheme {
  return { ...HOLIDAY_THEMES.christmas, id: "december-snow", label: "December snow", particles: { shape: "snowflake", motion: "fall", colors: FLAKE_COLORS[theme], density: 5 } };
}

/** One fixed object per app theme: HolidayParticles restarts its animation whenever it is given a different object. */
export const DECEMBER_SNOW: Readonly<Record<Theme, HolidayTheme>> = { dark: snow("dark"), light: snow("light") };
