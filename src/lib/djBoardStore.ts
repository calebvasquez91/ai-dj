"use client";

import { create } from "zustand";
import { PAD_STORAGE_KEY, RECORD_STORAGE_KEY, assignPad, clearPad, emptyPads, parsePads, parseRecord, prunePads, swapPads, type Pads } from "@/lib/djBoardPads";

interface DjBoardState {
  /** Whether the DJ board is showing. */
  open: boolean;
  /** The FX sound on each pad (ids), as read from this browser. */
  pads: Pads;
  /** The FX sound on the turntable disc (its id), or null for the built-in record. */
  record: string | null;
  /** What is really on the platter (a sound's id, null for the built-in record) and how loading `record` is going: they differ when the sound is still decoding, would not load, or is not for this playlist. */
  recordInUse: string | null;
  recordStatus: "ready" | "loading" | "failed";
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
  /** Puts an FX sound on the turntable disc (null: the built-in record). */
  setRecord: (fxId: string | null) => void;
  /** Clears the board to how it started: every pad empty, the built-in record on the disc, and every sound the board is playing stopped. */
  reset: () => void;
  /** Reported by the audio side: what is on the platter now and how the wanted record is loading. */
  setRecordStatus: (inUse: string | null, status: "ready" | "loading" | "failed") => void;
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
    record: null,
    recordInUse: null,
    recordStatus: "ready",
    loaded: false,
    trigger: { seq: 0, pad: 0 },
    preview: { seq: 0, fxId: null },
    stop: { seq: 0, pad: null },
    toggle: () => set((s) => ({ open: !s.open })),
    close: () => set({ open: false }),
    load: () => {
      if (get().loaded) return;
      let pads = emptyPads();
      let record: string | null = null;
      try {
        pads = parsePads(window.localStorage.getItem(PAD_STORAGE_KEY));
        record = parseRecord(window.localStorage.getItem(RECORD_STORAGE_KEY));
      } catch {
        // storage can be missing or throw: start empty
      }
      set({ pads, record, loaded: true });
    },
    assign: (pad, fxId) => setPads(assignPad(get().pads, pad, fxId)),
    swap: (a, b) => setPads(swapPads(get().pads, a, b)),
    clear: (pad) => setPads(clearPad(get().pads, pad)),
    prune: (knownIds) => {
      setPads(prunePads(get().pads, knownIds));
      // an empty library is a failed load (see prunePads), so it never takes the record off the disc
      const record = get().record;
      if (record != null && knownIds.size > 0 && !knownIds.has(record)) get().setRecord(null);
    },
    setRecordStatus: (inUse, status) => {
      const s = get();
      if (s.recordInUse !== inUse || s.recordStatus !== status) set({ recordInUse: inUse, recordStatus: status });
    },
    setRecord: (fxId) => {
      if (fxId === get().record) return;
      set({ record: fxId });
      try {
        if (fxId == null) window.localStorage.removeItem(RECORD_STORAGE_KEY);
        else window.localStorage.setItem(RECORD_STORAGE_KEY, JSON.stringify(fxId));
      } catch {
        // not remembered this time
      }
    },
    reset: () => {
      setPads(emptyPads());
      get().setRecord(null);
      set((s) => ({ stop: { seq: s.stop.seq + 1, pad: null } }));
    },
    triggerPad: (pad) => set((s) => ({ trigger: { seq: s.trigger.seq + 1, pad } })),
    previewFx: (fxId) => set((s) => ({ preview: { seq: s.preview.seq + 1, fxId } })),
    stopPad: (pad) => set((s) => ({ stop: { seq: s.stop.seq + 1, pad } })),
  };
});
