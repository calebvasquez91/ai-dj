"use client";

import { create } from "zustand";
import { MAX_SHOWN_AHEAD_SEC, NO_CLOCK, ScreenTime, type ClockState, type InternName } from "@/lib/internShift";

interface InternClockStore extends ClockState {
  /** When `shift.activeSec` was last heard from the server (this device's clock). */
  syncedAt: number;
  /** Asks where the clock stands (as a heartbeat when clocked in, so the countdown doesn't step back). */
  load: () => Promise<void>;
  /** Tells the server how long this page has been on screen this shift. Called every 30 seconds, and whenever the app is hidden or shown. */
  beat: () => Promise<void>;
  /** These two throw a message fit to show. */
  clockIn: (name: InternName) => Promise<void>;
  clockOut: () => Promise<void>;
}

async function ask(method: string, body?: unknown): Promise<ClockState> {
  const res = await fetch("/api/intern/clock", {
    method,
    cache: "no-store",
    keepalive: method === "PATCH", // so the one sent as the app is hidden or closed still arrives
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => null)) as (ClockState & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error || "Couldn't reach the clock. Please try again.");
  return { isIntern: data.isIntern, shift: data.shift };
}

/** This account's intern clock, as the server last described it. The server keeps the time; this only reports it and shows it. */
export const useInternClock = create<InternClockStore>((set, get) => {
  const screen = new ScreenTime();
  /** This page, to the server: its totals are its own, apart from another tab's or device's. Not a secret. */
  const source = Array.from({ length: 3 }, () => Math.random().toString(36).slice(2, 10).padEnd(8, "0")).join("");
  const take = async (method: string, body?: unknown) => {
    const state = await ask(method, body);
    // A new shift starts from nothing: time from before it isn't its own.
    if (state.shift?.id !== get().shift?.id) screen.reset(Date.now(), document.visibilityState === "visible");
    set({ ...state, syncedAt: Date.now() });
  };
  return {
    ...NO_CLOCK,
    syncedAt: 0,
    load: () => (get().shift ? get().beat() : take("GET").catch(() => {})),
    beat: async () => {
      // A total, not what is new: one that never arrives is made up for by the next, and one whose answer is lost isn't counted again.
      const total = screen.update(Date.now(), document.visibilityState === "visible");
      await take("PATCH", { source, total }).catch(() => {});
    },
    clockIn: (name) => take("POST", { name }),
    clockOut: () => take("DELETE"),
  };
});

/** Seconds on the clock right now: the server's figure plus what has passed since, up to about the next heartbeat. */
export function secondsNow(activeSec: number, syncedAt: number, now: number): number {
  return activeSec + Math.min(MAX_SHOWN_AHEAD_SEC, Math.max(0, Math.floor((now - syncedAt) / 1000)));
}
