// The maths of the DJ board's turntable disc. Turning the disc moves a "needle" along a record (a short recording that repeats, like a record that goes round); what you hear is the stretch of
// the record the needle just crossed, played at the speed you turned it and backwards when you turn it backwards. Pure, so it is tested; lib/platterPlayer.ts turns the plans into sound.

/** Seconds of record under the needle for one full turn of the disc: 1.8 s is a real record at 33 1/3 rpm, so turning the disc at the speed of a record playing gives the record's normal speed. */
export const SECONDS_PER_TURN = 1.8;

/** The shortest and longest real-time slice one move of the disc is played over, seconds (events arrive every few milliseconds; a long gap is a pause, not a slow move). */
export const MIN_SLICE_SEC = 0.004;
export const MAX_SLICE_SEC = 0.06;

/** A move that covers less than this much record (seconds) is too small to hear: the disc is treated as held still. */
export const MIN_RECORD_SEC = 0.0004;

/** The fastest and slowest a slice plays, as a multiple of normal speed. */
export const MIN_RATE = 0.05;
export const MAX_RATE = 6;

/** How fast a released disc slows down: its speed falls to 1/e of itself in this many seconds. */
export const FRICTION_SEC = 0.35;
/** A freewheeling disc stops below this speed, radians per second (about a tenth of a turn a second). */
export const STOP_SPEED = 0.6;

/** The change from angle `prev` to angle `cur` (radians), taken the short way round: between -PI and PI. */
export function angleDelta(prev: number, cur: number): number {
  let d = cur - prev;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** A position on a record of `length` seconds, wrapped to [0, length) (the record goes round). */
export function wrapPosition(pos: number, length: number): number {
  if (!(length > 0)) return 0;
  const m = pos % length;
  return m < 0 ? m + length : m;
}

export interface Slice {
  /** Where on the record the slice starts, seconds (already wrapped). */
  fromSec: number;
  /** Record seconds it covers; always positive. */
  recordSec: number;
  /** True when the disc was turned backwards: the slice is read from its far end to its start. */
  reversed: boolean;
  /** Real seconds it should last, the clamped time since the last move. */
  realSec: number;
  /** Playback rate that makes `recordSec` of record last `realSec`. */
  rate: number;
}

/**
 * One move of the disc: the needle was at `posSec`, the disc turned by `deltaAngle` radians over `dtSec` real seconds. Gives where the needle is now and the slice to play (null when the move is too
 * small to hear, or there is no record).
 */
export function planSlice(posSec: number, deltaAngle: number, dtSec: number, recordLengthSec: number): { nextPosSec: number; slice: Slice | null } {
  if (!(recordLengthSec > 0)) return { nextPosSec: 0, slice: null };
  const move = (deltaAngle / (Math.PI * 2)) * SECONDS_PER_TURN; // signed record seconds
  const nextPosSec = wrapPosition(posSec + move, recordLengthSec);
  const recordSec = Math.min(Math.abs(move), recordLengthSec);
  if (recordSec < MIN_RECORD_SEC) return { nextPosSec, slice: null };
  const realSec = Math.min(MAX_SLICE_SEC, Math.max(MIN_SLICE_SEC, Number.isFinite(dtSec) ? dtSec : MIN_SLICE_SEC));
  const rate = Math.min(MAX_RATE, Math.max(MIN_RATE, recordSec / realSec));
  return { nextPosSec, slice: { fromSec: wrapPosition(posSec, recordLengthSec), recordSec, reversed: move < 0, realSec, rate } };
}

/** Samples of a slice read off the record (mono), going backwards for a reversed slice and wrapping round the end; the first and last couple of milliseconds are faded so slices join without clicks. */
export function extractSlice(data: Float32Array, sampleRate: number, slice: Pick<Slice, "fromSec" | "recordSec" | "reversed">): Float32Array {
  const length = data.length;
  const count = Math.max(1, Math.round(slice.recordSec * sampleRate));
  const out = new Float32Array(count);
  if (length === 0) return out;
  const start = Math.round(slice.fromSec * sampleRate);
  const step = slice.reversed ? -1 : 1;
  for (let i = 0; i < count; i++) {
    const idx = (((start + step * i) % length) + length) % length;
    out[i] = data[idx];
  }
  const fade = Math.min(Math.floor(count / 4), Math.round(0.002 * sampleRate));
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    out[i] *= g;
    out[count - 1 - i] *= g;
  }
  return out;
}

/** The speed of a released disc after `dtSec` more seconds of friction, radians per second; 0 once it is slow enough to stop. */
export function freewheelSpeed(omega: number, dtSec: number): number {
  const next = omega * Math.exp(-dtSec / FRICTION_SEC);
  return Math.abs(next) < STOP_SPEED ? 0 : next;
}

/** The fastest the disc is taken to turn, radians per second (about six turns a second): a faster reading is noise, not a hand. */
export const MAX_SPEED = 40;
/** A reading over a shorter gap than this (seconds) is ignored: two events a millisecond apart say nothing reliable about speed. */
export const MIN_READING_DT = 0.002;

/** The turn speed a move says, radians per second, or null when the gap is too short to tell. */
export function speedReading(deltaAngle: number, dtSec: number): number | null {
  return dtSec >= MIN_READING_DT ? deltaAngle / dtSec : null;
}

/** A speed held within what a hand can do. */
export function clampSpeed(omega: number): number {
  return Math.max(-MAX_SPEED, Math.min(MAX_SPEED, omega));
}

/** One mono record from a decoded sound's channels: their average, as long as the first channel. A mono sound comes back as a copy. */
export function mixToMono(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  const length = channels[0].length;
  const out = new Float32Array(length);
  for (const data of channels) {
    const n = Math.min(length, data.length);
    for (let i = 0; i < n; i++) out[i] += data[i] / channels.length;
  }
  return out;
}

/** A smoothed speed from successive readings (exponential average), so one jittery event does not decide how fast a released disc keeps going. */
export function smoothSpeed(previous: number, reading: number, weight = 0.4): number {
  return previous * (1 - weight) + reading * weight;
}

/**
 * The record the disc has until you drop a sound on it: one turn (SECONDS_PER_TURN) of four short bass stabs and a click on each, a pattern that turns into the familiar chops and
 * wikka-wikka when it is turned back and forth. Mono and deterministic.
 */
export function synthesizeRecord(sampleRate: number): Float32Array {
  const frames = Math.round(SECONDS_PER_TURN * sampleRate);
  const out = new Float32Array(frames);
  const stabs = 4;
  const notes = [55, 55, 82.41, 73.42]; // A1 A1 E2 D2
  const per = frames / stabs;
  let seed = 1234567;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296 - 0.5;
  };
  let low = 0;
  for (let s = 0; s < stabs; s++) {
    let phase = 0;
    for (let i = 0; i < per; i++) {
      const t = i / sampleRate;
      const env = Math.exp(-t * 7) * Math.min(1, i / (0.003 * sampleRate));
      phase += (notes[s] * (1 + 0.6 * Math.exp(-t * 20))) / sampleRate; // a small pitch drop at the start of each stab
      const saw = 2 * (phase - Math.floor(phase + 0.5));
      const click = i < 0.004 * sampleRate ? rand() * 1.5 : 0;
      low += 0.35 * (saw + click - low); // soften the saw
      const idx = Math.floor(s * per + i);
      if (idx < frames) out[idx] = low * env;
    }
  }
  // Scaled so the loudest point is 0.9: the stabs are made by filtering a saw and noise, which can run past 1.
  let peak = 0;
  for (let i = 0; i < frames; i++) peak = Math.max(peak, Math.abs(out[i]));
  if (peak > 0) for (let i = 0; i < frames; i++) out[i] = (out[i] / peak) * 0.9;
  return out;
}
