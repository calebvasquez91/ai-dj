"use client";

import { useSyncExternalStore } from "react";
import { HolidayParticles } from "@/components/HolidayParticles";
import { DECEMBER_SNOW, isSnowSeason } from "@/lib/decemberSnow";
import { useStore } from "@/lib/store";
import { useTheme } from "@/lib/theme";

const RECHECK_MS = 60_000;

/** Looks at the date again every minute and on returning to the tab, so an app left open starts and stops the snow at the month's edges. */
function subscribe(onChange: () => void) {
  const timer = setInterval(onChange, RECHECK_MS);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onChange);
  };
}

/**
 * Snow falling behind every page during December (mounted once in the (app) layout). It sits under the app shell like MusicWaveBackground, so it never covers
 * words, images or controls and never takes a click. HolidayParticles holds it to its budget: none with reduced motion, fewer flakes on a weak device.
 * Spooky Music keeps its own backdrop, so there is no snow while it plays,
 * and the full-screen Now Playing panel is opaque, so nothing is drawn behind it while it is open.
 */
export function DecemberSnow() {
  // False on the server: only the browser knows the person's local date.
  const inSeason = useSyncExternalStore(subscribe, () => isSnowSeason(), () => false);
  const spooky = useStore((s) => s.activePlaylistTheme === "spooky");
  const covered = useStore((s) => s.nowPlayingExpanded);
  const theme = useTheme((s) => s.theme);

  if (!inSeason || spooky || covered) return null;
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" aria-hidden="true">
      <HolidayParticles theme={DECEMBER_SNOW[theme]} />
    </div>
  );
}
