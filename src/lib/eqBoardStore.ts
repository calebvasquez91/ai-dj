"use client";

import { create } from "zustand";
import { useDjActivity } from "@/lib/djActivityStore";
import { clampBoardDb, describeTouch, EQ_BANDS, FLAT_EQ, type EqBand, type EqBoardValues } from "@/lib/eqBoard";

interface EqBoardState extends EqBoardValues {
  /** When the listener last touched the board (ms since 1970), or null when the DJ has the EQ. */
  touchedAtMs: number | null;
  /** Counts the listener's changes; the deck engine writes the board to the playing deck whenever it moves. */
  userSeq: number;
  /** The real value (dB) of each band on the playing deck, read back from its filter nodes: the DJ's moves show here too. */
  live: Record<EqBand, number>;
  /** The bands the listener has set during this hand-off: those show what they set, the rest show what the deck is really doing. */
  held: Record<EqBand, boolean>;
  /** The value of each band at its last line in the feed, so a click that moves nothing adds no line. */
  logged: Record<EqBand, number>;
  setBand: (band: EqBand, db: number) => void;
  logBand: (band: EqBand) => void;
  toggleKill: (band: EqBand) => void;
  /** The listener puts everything flat and gives the EQ back to the DJ. */
  handBack: () => void;
  /** A new song: the deck's own filters were reset by the engine, so the board starts flat without the engine having anything to write. */
  resetForNewSong: () => void;
  /**
   * The DJ moved these bands itself: what the listener left on them no longer describes the deck, so they go flat on the board (nothing is written). The hand-off
   * only ends once no band is left in the listener's hands.
   */
  releaseBands: (bands: EqBand[]) => void;
  setLive: (live: Record<EqBand, number>) => void;
}

const FLAT_LIVE: Record<EqBand, number> = { low: 0, mid: 0, high: 0 };
const NONE_HELD: Record<EqBand, boolean> = { low: false, mid: false, high: false };

export const useEqBoard = create<EqBoardState>((set, get) => ({
  ...FLAT_EQ,
  touchedAtMs: null,
  userSeq: 0,
  live: FLAT_LIVE,
  held: NONE_HELD,
  logged: FLAT_LIVE,
  setBand: (band, db) => {
    const value = clampBoardDb(db);
    set((s) => ({
      values: { ...s.values, [band]: value },
      kills: { ...s.kills, [band]: false },
      held: { ...s.held, [band]: true },
      touchedAtMs: Date.now(),
      userSeq: s.userSeq + 1,
    }));
  },
  /** A drag of a knob has ended: one line in the feed for the whole drag, and none when it ended where it started. */
  logBand: (band) => {
    const s = get();
    const db = s.values[band];
    if (db === s.logged[band]) return;
    set({ logged: { ...s.logged, [band]: db } });
    useDjActivity.getState().push("you", describeTouch(band, db, false));
  },
  toggleKill: (band) => {
    const killed = !get().kills[band];
    set((s) => ({ kills: { ...s.kills, [band]: killed }, held: { ...s.held, [band]: true }, touchedAtMs: Date.now(), userSeq: s.userSeq + 1 }));
    useDjActivity.getState().push("you", describeTouch(band, get().values[band], killed));
  },
  handBack: () => {
    set((s) => ({ ...FLAT_EQ, held: NONE_HELD, logged: FLAT_LIVE, touchedAtMs: null, userSeq: s.userSeq + 1 }));
    useDjActivity.getState().push("you", "You put the EQ flat and gave it back to the DJ");
  },
  resetForNewSong: () => {
    const s = get();
    if (s.touchedAtMs == null && EQ_BANDS.every((b) => !s.kills[b] && !s.held[b] && s.values[b] === 0)) return;
    set({ ...FLAT_EQ, held: NONE_HELD, logged: FLAT_LIVE, touchedAtMs: null });
  },
  releaseBands: (bands) => {
    const s = get();
    if (bands.every((b) => !s.kills[b] && !s.held[b] && s.values[b] === 0)) return;
    const values = { ...s.values };
    const kills = { ...s.kills };
    const held = { ...s.held };
    const logged = { ...s.logged };
    for (const b of bands) {
      values[b] = 0;
      kills[b] = false;
      held[b] = false;
      logged[b] = 0;
    }
    set({ values, kills, held, logged, touchedAtMs: EQ_BANDS.some((b) => held[b]) ? s.touchedAtMs : null });
  },
  setLive: (live) => {
    const cur = get().live;
    if (EQ_BANDS.every((b) => Math.abs(cur[b] - live[b]) < 0.05)) return;
    set({ live });
  },
}));
