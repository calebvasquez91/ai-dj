/**
 * Tempo-octave arithmetic shared by the mix engine and the analysis core. A leaf module on purpose: the analysis Web
 * Worker imports the core, and must not drag the mix engine's transition tables and cue logic in with it.
 */

/** Below this confidence a tempo estimate is not a reading at all: the analysis falls back to its neutral default. */
export const MIN_TEMPO_CONFIDENCE = 0.15;

/**
 * How confident the tempo estimate needs to be before we bet a
 * precision-dependent technique (a blend, an EQ mix, a tempo ramp) on it.
 * This is stricter than MIN_TEMPO_CONFIDENCE above (0.15,
 * which only decides "is this real data or the 120 BPM fallback") —
 * two tracks that *both* fell back to that same neutral 120 would
 * otherwise read as a perfect bpmDelta-of-0 tempo match and get blended,
 * even though nothing about their real tempos is actually known.
 */
export const MIN_TEMPO_CONFIDENCE_FOR_TRUST = 0.35;

/** How far apart (as a ratio) two readings of one song's tempo may be, in the same octave, and still be the same tempo: about what rounding to a whole BPM explains. */
export const SAME_TEMPO_TOLERANCE = 0.01;

/** True when two readings are the same tempo. Unlike bestTempoRatio, half and double time are NOT the same: their beat grids differ. */
export function sameTempo(bpmA: number, bpmB: number): boolean {
  return bpmA > 0 && bpmB > 0 && Math.abs(bpmA / bpmB - 1) <= SAME_TEMPO_TOLERANCE;
}

/** BPM ratio (a/b) adjusted to whichever octave (1x, 2x, 0.5x) sits closest to 1 — treats double/half-tempo as compatible. */
export function bestTempoRatio(bpmA: number, bpmB: number): number {
  if (bpmA <= 0 || bpmB <= 0) return 1;
  const raw = bpmA / bpmB;
  const candidates = [raw, raw * 2, raw / 2];
  return candidates.reduce((best, r) => (Math.abs(r - 1) < Math.abs(best - 1) ? r : best));
}
