"use client";

import { create } from "zustand";
import { MAX_SHOWN_AHEAD_SEC, NO_CLOCK, ScreenTime, isInternName, type ClockState, type InternName } from "@/lib/internShift";

interface InternClockStore extends ClockState {
  /** When `shift.activeSec` was last heard from the server (this device's clock). */
  syncedAt: number;
  /** Asks where the clock stands (as a heartbeat when clocked in, so the countdown doesn't step back). */
  load: () => Promise<void>;
  /** Tells the server how long this page has been on screen this shift. Called every 30 seconds, and whenever the app is hidden or shown. */
  beat: () => Promise<void>;
  /** These two throw a message fit to show; clockIn a NameTaken when that name is on the clock already and `join` doesn't say it is the same person. */
  clockIn: (name: InternName, join?: boolean) => Promise<void>;
  clockOut: () => Promise<void>;
  /** "Not you?": this device forgets the name. The shift goes on for whoever it belongs to. */
  leave: () => void;
}

export class NameTaken extends Error {}

export const NAME_KEY = "qdj-intern-name";
/** Used only where the browser won't store the name, so another tab's clocking out or in is never missed. */
let nameHere: InternName | null = null;

/** The name this device is clocked in under, or null. Interns can share an account, so each device has to remember who is using it. */
export function clockedInAs(): InternName | null {
  try {
    const name = localStorage.getItem(NAME_KEY);
    return isInternName(name) ? name : nameHere;
  } catch {
    return nameHere;
  }
}

function remember(name: InternName | null): void {
  nameHere = null;
  try {
    if (name) localStorage.setItem(NAME_KEY, name);
    else localStorage.removeItem(NAME_KEY);
  } catch {
    nameHere = name; // for as long as this page is open
  }
}

async function ask(method: string, name: InternName | null, body?: object): Promise<ClockState> {
  const inBody = method === "POST" || method === "PATCH";
  const res = await fetch(`/api/intern/clock${!inBody && name ? `?name=${name}` : ""}`, {
    method,
    cache: "no-store",
    keepalive: method === "PATCH", // so the one sent as the app is hidden or closed still arrives
    ...(inBody ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ name, ...body }) } : {}),
  });
  const data = (await res.json().catch(() => null)) as (ClockState & { error?: string; taken?: boolean }) | null;
  if (data?.taken) throw new NameTaken(data.error);
  if (!res.ok || !data) throw new Error(data?.error || "Couldn't reach the clock. Please try again.");
  return { isIntern: data.isIntern, shift: data.shift, onClock: data.onClock };
}

/** The intern clock of whoever is clocked in on this device, as the server last described it. The server keeps the time; this only reports it and shows it. */
export const useInternClock = create<InternClockStore>((set, get) => {
  const screen = new ScreenTime();
  const newSource = () => Array.from({ length: 3 }, () => Math.random().toString(36).slice(2, 10).padEnd(8, "0")).join("");
  /** This page's count, to the server: its totals are its own, apart from another tab's or device's. Not a secret. */
  let source = newSource();
  const take = async (method: string, { name = clockedInAs(), body }: { name?: InternName | null; body?: object } = {}) => {
    const before = clockedInAs();
    const state = await ask(method, name, body);
    if (clockedInAs() !== before) return; // someone clocked in or out here while this was on its way: it is about how things were
    if ((state.shift ? name : null) !== before) remember(state.shift ? name : null);
    // A new shift starts from nothing: time from before it isn't its own.
    // Under a new id, or someone back in the same shift would earn nothing until this count passed the one the server remembers.
    if (state.shift?.id !== get().shift?.id) {
      screen.reset(Date.now(), document.visibilityState === "visible");
      source = newSource();
    }
    set({ ...state, syncedAt: Date.now() });
  };
  return {
    ...NO_CLOCK,
    syncedAt: 0,
    load: () => (get().shift ? get().beat() : take("GET").catch(() => {})),
    beat: async () => {
      // Another tab changed who is clocked in here: this page's time was the last person's, so it isn't sent for the new one.
      if (get().shift?.name !== clockedInAs()) return take("GET").catch(() => {});
      // A total, not what is new: one that never arrives is made up for by the next, and one whose answer is lost isn't counted again.
      const total = screen.update(Date.now(), document.visibilityState === "visible");
      await take("PATCH", { body: { source, total } }).catch(() => {});
    },
    clockIn: async (name, join = false) => {
      // Someone may have clocked in on this device in another tab since this one last asked: their shift stands.
      if (clockedInAs()) await take("GET");
      const here = get().shift;
      if (here && here.name !== name) throw new Error(`${here.name} is already clocked in on this device.`);
      if (!here) await take("POST", { name, body: { join } });
    },
    clockOut: () => take("DELETE"),
    leave: () => {
      remember(null);
      set({ shift: null });
      void get().load(); // who is on the clock, for the menu
    },
  };
});

/** Seconds on the clock right now: the server's figure plus what has passed since, up to about the next heartbeat. */
export function secondsNow(activeSec: number, syncedAt: number, now: number): number {
  return activeSec + Math.min(MAX_SHOWN_AHEAD_SEC, Math.max(0, Math.floor((now - syncedAt) / 1000)));
}
