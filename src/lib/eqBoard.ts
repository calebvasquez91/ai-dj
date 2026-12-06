// The mini EQ board: three bands (low, mid, high) of the song that is playing, which the listener can play by hand while the Auto DJ works its own EQ. Pure: the
// numbers a knob and a kill button stand for, and the rule for who has the EQ. The player (DualDeckStage) writes the values to the deck's three filter nodes.
//
// Sharing with the DJ: when the listener touches the board, the DJ keeps its hands off the EQ for EQ_HANDOFF_BARS bars of the song, then goes back to its own
// moves. A low cut the DJ had made and not yet undone is dropped when the listener takes over, so the DJ never "returns the bass" over the listener's own setting.

export type EqBand = "low" | "mid" | "high";
export const EQ_BANDS: readonly EqBand[] = ["low", "mid", "high"];
export const EQ_BAND_LABELS: Record<EqBand, string> = { low: "Low", mid: "Mid", high: "High" };

/** The knob's range, in dB, and where a kill button puts a band (a band that is killed is effectively silent). */
export const EQ_BOARD_MIN_DB = -24;
export const EQ_BOARD_MAX_DB = 6;
export const EQ_KILL_DB = -40;

/** The DJ leaves the EQ alone for this many bars of the song after the listener's last touch. */
export const EQ_HANDOFF_BARS = 8;
/** Used for the length of a bar when the song's tempo is not known. */
const FALLBACK_BPM = 120;

export interface EqBoardValues {
  values: Record<EqBand, number>;
  kills: Record<EqBand, boolean>;
}

export const FLAT_EQ: EqBoardValues = {
  values: { low: 0, mid: 0, high: 0 },
  kills: { low: false, mid: false, high: false },
};

export function clampBoardDb(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.min(EQ_BOARD_MAX_DB, Math.max(EQ_BOARD_MIN_DB, db));
}

/** What the band's filter node should be set to: the kill level when it is killed, else the knob. */
export function bandTarget(board: EqBoardValues, band: EqBand): number {
  return board.kills[band] ? EQ_KILL_DB : clampBoardDb(board.values[band]);
}

export function isFlat(board: EqBoardValues): boolean {
  return EQ_BANDS.every((band) => !board.kills[band] && board.values[band] === 0);
}

/** How long the DJ stays out of the EQ after a touch, in milliseconds, for a song of this tempo. */
export function handoffMs(bpm: number | null | undefined): number {
  const tempo = bpm && bpm > 0 ? bpm : FALLBACK_BPM;
  return EQ_HANDOFF_BARS * 4 * (60 / tempo) * 1000;
}

/** True while the listener has the EQ: it was touched less than the hand-off ago. */
export function handoffActive(touchedAtMs: number | null, nowMs: number, bpm: number | null | undefined): boolean {
  if (touchedAtMs == null) return false;
  return nowMs - touchedAtMs < handoffMs(bpm);
}

/** Bars of the hand-off still to go (rounded up), 0 when the DJ has the EQ. */
export function handoffBarsLeft(touchedAtMs: number | null, nowMs: number, bpm: number | null | undefined): number {
  if (!handoffActive(touchedAtMs, nowMs, bpm)) return 0;
  const barMs = 4 * (60 / (bpm && bpm > 0 ? bpm : FALLBACK_BPM)) * 1000;
  return Math.max(1, Math.ceil((handoffMs(bpm) - (nowMs - (touchedAtMs as number))) / barMs));
}

/** What a touch is called in the activity feed. */
export function describeTouch(band: EqBand, db: number, killed: boolean): string {
  const name = EQ_BAND_LABELS[band].toLowerCase();
  if (killed) return `You killed the ${name}`;
  if (Math.abs(db) < 0.25) return `You put the ${name} back to flat`;
  return `You moved the ${name} to ${db > 0 ? "+" : ""}${db.toFixed(0)} dB`;
}
