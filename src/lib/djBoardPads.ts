// The DJ board's pads: which FX sound is on each one. Pure rules (assign, swap, clear, read back what was saved), kept here so they are tested; the browser store that
// holds them is lib/djBoardStore.ts and the sound itself is made by lib/padPlayer.ts. A pad holds an FX sound's id, or null when it is empty.

/** How many pads the board has. */
export const PAD_COUNT = 4;

/** Where this browser remembers the pads. */
export const PAD_STORAGE_KEY = "ai-dj:dj-board-pads";

/** Where this browser remembers which FX sound is on the turntable disc (absent: the built-in record). */
export const RECORD_STORAGE_KEY = "ai-dj:dj-board-record";

/** Reads the saved record back: a sound id, or null for the built-in record. */
export function parseRecord(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === "string" && v !== "" ? v : null;
  } catch {
    return null;
  }
}

/** One entry per pad: an FX sound id, or null for an empty pad. */
export type Pads = (string | null)[];

export function emptyPads(): Pads {
  return Array.from({ length: PAD_COUNT }, () => null);
}

const validIndex = (i: number) => Number.isInteger(i) && i >= 0 && i < PAD_COUNT;

/** Reads the saved pads back: anything that is not a list of text-or-null gives an empty board, a short or long list is cut or padded to PAD_COUNT, and a sound saved twice stays on its first pad only. */
export function parsePads(raw: string | null | undefined): Pads {
  if (!raw) return emptyPads();
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return emptyPads();
    const seen = new Set<string>();
    return Array.from({ length: PAD_COUNT }, (_, i) => {
      const id = v[i];
      if (typeof id !== "string" || id === "" || seen.has(id)) return null;
      seen.add(id);
      return id;
    });
  } catch {
    return emptyPads();
  }
}

/** Puts a sound on a pad, replacing what was there. A sound sits on one pad at a time, so if it was on another pad it moves from there (that pad is emptied). */
export function assignPad(pads: Pads, index: number, fxId: string): Pads {
  if (!validIndex(index) || !fxId) return pads;
  return pads.map((id, i) => (i === index ? fxId : id === fxId ? null : id));
}

/** Swaps what two pads hold (a pad dragged onto another). */
export function swapPads(pads: Pads, a: number, b: number): Pads {
  if (!validIndex(a) || !validIndex(b) || a === b) return pads;
  const next = [...pads];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

/** Empties a pad (a pad dragged off the board). */
export function clearPad(pads: Pads, index: number): Pads {
  if (!validIndex(index) || pads[index] == null) return pads;
  return pads.map((id, i) => (i === index ? null : id));
}

/**
 * Empties the pads whose sound is no longer in the library (it was deleted), once the library is known. An EMPTY library is taken to mean it did not load (the store marks the
 * FX library loaded even after a failed request), so it empties nothing: a bad connection must not cost anyone their layout.
 */
export function prunePads(pads: Pads, knownIds: ReadonlySet<string>): Pads {
  if (knownIds.size === 0) return pads;
  return pads.some((id) => id != null && !knownIds.has(id)) ? pads.map((id) => (id != null && knownIds.has(id) ? id : null)) : pads;
}
