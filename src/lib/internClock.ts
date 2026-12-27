"use client";

import { create } from "zustand";
import { MAX_BEAT_CREDIT_SEC, NO_CLOCK, type ClockState, type InternName } from "@/lib/internShift";

interface InternClockStore extends ClockState {
  /** When `shift.activeSec` was last heard from the server (this device's clock). */
  syncedAt: number;
  load: () => Promise<void>;
  /** "The app is open on screen": the server credits the time and answers how much there is. */
  beat: () => Promise<void>;
  /** These two throw a message fit to show. */
  clockIn: (name: InternName) => Promise<void>;
  clockOut: () => Promise<void>;
}

async function ask(method: string, body?: unknown): Promise<ClockState> {
  const res = await fetch("/api/intern/clock", {
    method,
    cache: "no-store",
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => null)) as (ClockState & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error || "Couldn't reach the clock. Please try again.");
  return { isIntern: data.isIntern, shift: data.shift };
}

/** This account's intern clock, as the server last described it. The server keeps the time; this only shows it. */
export const useInternClock = create<InternClockStore>((set) => {
  const take = async (method: string, body?: unknown) => {
    const state = await ask(method, body);
    set({ ...state, syncedAt: Date.now() });
  };
  const quietly = (method: string) => take(method).catch(() => {}); // offline for a moment: the next one catches up
  return {
    ...NO_CLOCK,
    syncedAt: 0,
    load: () => quietly("GET"),
    beat: () => quietly("PATCH"),
    clockIn: (name) => take("POST", { name }),
    clockOut: () => take("DELETE"),
  };
});

/** Seconds on the clock right now: the server's figure plus what has passed since, no more than the next heartbeat could add. */
export function secondsNow(activeSec: number, syncedAt: number, now: number): number {
  return activeSec + Math.min(MAX_BEAT_CREDIT_SEC, Math.max(0, Math.floor((now - syncedAt) / 1000)));
}
