"use client";

import { create } from "zustand";
import { PAD_STORAGE_KEY, assignPad, clearPad, emptyPads, parsePads, prunePads, swapPads, type Pads } from "@/lib/djBoardPads";

interface DjBoardState {
  /** Whether the DJ board is showing. */
  open: boolean;
  /** The FX sound on each pad (ids), as read from this browser. */
  pads: Pads;
  /** Set once the saved pads have been read (they cannot be read on the server). */
  loaded: boolean;
  /** A press of a pad: the deck engine plays that pad's sound for each new `seq`, starting it over if it is already sounding (that restart is the stutter). */
  trigger: { seq: number; pad: number };
  /** A tap on a sound in the list, to hear it before putting it on a pad. */
  preview: { seq: number; fxId: string | null };
  /** A request to cut one pad's sound off (a pad picked up to be dragged), or null for all of them. */
  stop: { seq: number; pad: number | null };
  toggle: () => void;
  close: () => void;
  load: () => void;
  assign: (pad: number, fxId: string) => void;
  swap: (a: number, b: number) => void;
  clear: (pad: number) => void;
  /** Drops pads whose sound has left the library. */
  prune: (knownIds: ReadonlySet<string>) => void;
  triggerPad: (pad: number) => void;
  previewFx: (fxId: string) => void;
  stopPad: (pad: number | null) => void;
}

function save(pads: Pads): void {
  try {
    window.localStorage.setItem(PAD_STORAGE_KEY, JSON.stringify(pads));
  } catch {
    // not remembered this time
  }
}

export const useDjBoard = create<DjBoardState>((set, get) => {
  const setPads = (pads: Pads) => {
    if (pads === get().pads) return;
    set({ pads });
    save(pads);
  };
  return {
    open: false,
    pads: emptyPads(),
    loaded: false,
    trigger: { seq: 0, pad: 0 },
    preview: { seq: 0, fxId: null },
    stop: { seq: 0, pad: null },
    toggle: () => set((s) => ({ open: !s.open })),
    close: () => set({ open: false }),
    load: () => {
      if (get().loaded) return;
      let pads = emptyPads();
      try {
        pads = parsePads(window.localStorage.getItem(PAD_STORAGE_KEY));
      } catch {
        // storage can be missing or throw: start empty
      }
      set({ pads, loaded: true });
    },
    assign: (pad, fxId) => setPads(assignPad(get().pads, pad, fxId)),
    swap: (a, b) => setPads(swapPads(get().pads, a, b)),
    clear: (pad) => setPads(clearPad(get().pads, pad)),
    prune: (knownIds) => setPads(prunePads(get().pads, knownIds)),
    triggerPad: (pad) => set((s) => ({ trigger: { seq: s.trigger.seq + 1, pad } })),
    previewFx: (fxId) => set((s) => ({ preview: { seq: s.preview.seq + 1, fxId } })),
    stopPad: (pad) => set((s) => ({ stop: { seq: s.stop.seq + 1, pad } })),
  };
});
