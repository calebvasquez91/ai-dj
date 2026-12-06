"use client";

import { create } from "zustand";
import { pushActivity, type ActivityEntry, type ActivityKind } from "@/lib/djActivity";

interface DjActivityState {
  /** Newest first. */
  entries: ActivityEntry[];
  nextId: number;
  /** Adds a line to the AI DJ board's feed. */
  push: (kind: ActivityKind, text: string | null | undefined) => void;
  clear: () => void;
}

/** What the DJ (and the listener, on the EQ board) did, for the AI DJ board in the Mixer. Written by the deck engine and the move settings store; read only by the board. */
export const useDjActivity = create<DjActivityState>((set, get) => ({
  entries: [],
  nextId: 1,
  push: (kind, text) => {
    if (!text) return;
    const { entries, nextId } = get();
    const next = pushActivity(entries, { id: nextId, atMs: Date.now(), kind, text });
    if (next !== entries) set({ entries: next, nextId: nextId + 1 });
  },
  clear: () => set({ entries: [], nextId: 1 }),
}));
