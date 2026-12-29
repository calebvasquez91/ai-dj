// Plays the DJ board's turntable disc. The disc's moves (lib/scratchPlatter.ts) arrive as "the disc turned this far in this long"; each one is played as a short grain cut from the record, forwards or
// backwards, at the speed it was turned. When the person lets go of a spinning disc it keeps turning and slows down by itself (a freewheeling platter). Written against a minimal audio-context shape so it
// can be tested without a browser; components/DjBoardAudio.tsx hands it the real one. It is a separate voice from the pads and from the Auto DJ's own scratches (lib/scratchAudio.ts), which it never touches.
import { MIN_SLICE_SEC, extractSlice, freewheelSpeed, planSlice, type Slice } from "@/lib/scratchPlatter";

export interface PlatterAudioContext {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly state?: string;
  resume?: () => Promise<void>;
  createBuffer(channels: number, length: number, sampleRate: number): { getChannelData(channel: number): Float32Array };
  createGain(): {
    gain: { value: number; cancelScheduledValues(t: number): void; setValueAtTime(v: number, t: number): void; linearRampToValueAtTime(v: number, t: number): void };
    connect(to: unknown): unknown;
    disconnect(): void;
  };
  createBufferSource(): {
    buffer: unknown;
    playbackRate: { value: number };
    connect(to: unknown): unknown;
    disconnect(): void;
    start(when?: number): void;
    stop(when?: number): void;
    addEventListener(type: "ended", listener: () => void): void;
  };
}

export interface PlatterDeps {
  getContext: () => PlatterAudioContext | null;
  getDestination: () => unknown;
  /** The gain the scratch plays at. Read on every move so the volume applies at once. */
  getLevel: () => number;
  /** Called just before a stopped audio context is woken for this sound, so the deck engine does not take it for the system giving the audio back. */
  onWake?: () => void;
  /** Frame scheduling for the freewheel; the browser's by default. */
  requestFrame?: (callback: (nowMs: number) => void) => number;
  cancelFrame?: (handle: number) => void;
}

/** Most grains sounding at once; a burst of fast moves drops the oldest rather than piling up. */
const MAX_LIVE_GRAINS = 8;
/** How long a grain that is cut off (dropped, or stopped by Stop) takes to fade out, seconds: a few milliseconds, so it does not click. */
export const CUT_FADE_SEC = 0.004;

export function createPlatterPlayer(deps: PlatterDeps) {
  let record: Float32Array | null = null;
  let recordRate = 44100;
  let position = 0; // the needle, seconds along the record
  type Grain = { source: { stop(when?: number): void; disconnect(): void }; gain: { gain: { value: number; cancelScheduledValues(t: number): void; setValueAtTime(v: number, t: number): void; linearRampToValueAtTime(v: number, t: number): void }; disconnect(): void } };
  const live: Grain[] = [];
  // Moves too short to play on their own (events a millisecond apart) are added up until there is enough to play, so a fast pointer is played at its true speed instead of as overlapping slow grains.
  let pendingAngle = 0;
  let pendingDt = 0;
  let frame: number | null = null;
  let grains = 0;
  const raf = deps.requestFrame ?? ((cb) => requestAnimationFrame(cb));
  const caf = deps.cancelFrame ?? ((h) => cancelAnimationFrame(h));

  function stopFreewheel() {
    if (frame != null) caf(frame);
    frame = null;
  }

  /** Fades a grain out over CUT_FADE_SEC and stops it. */
  function cut(grain: Grain) {
    const ctx = deps.getContext();
    try {
      if (!ctx) {
        grain.source.stop();
        return;
      }
      const now = ctx.currentTime;
      grain.gain.gain.cancelScheduledValues(now);
      grain.gain.gain.setValueAtTime(grain.gain.gain.value, now);
      grain.gain.gain.linearRampToValueAtTime(0, now + CUT_FADE_SEC);
      grain.source.stop(now + CUT_FADE_SEC + 0.002);
    } catch {
      // already ended
    }
  }

  function playSlice(ctx: PlatterAudioContext, slice: Slice) {
    if (!record) return;
    const destination = deps.getDestination();
    if (!destination) return;
    const samples = extractSlice(record, recordRate, slice);
    const buffer = ctx.createBuffer(1, samples.length, recordRate);
    buffer.getChannelData(0).set(samples);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = slice.rate;
    const gain = ctx.createGain();
    gain.gain.value = deps.getLevel();
    source.connect(gain);
    gain.connect(destination);
    const grain: Grain = { source, gain };
    live.push(grain);
    while (live.length > MAX_LIVE_GRAINS) {
      const old = live.shift();
      if (old) cut(old);
    }
    source.addEventListener("ended", () => {
      const i = live.indexOf(grain);
      if (i >= 0) live.splice(i, 1);
      try {
        source.disconnect();
        gain.disconnect();
      } catch {
        // already disconnected
      }
    });
    source.start(ctx.currentTime);
    grains++;
  }

  /** The disc turned by `deltaAngle` radians over `dtSec` seconds. Returns false when there is nothing to play on (no record, or no audio yet). */
  function spin(deltaAngle: number, dtSec: number): boolean {
    const ctx = deps.getContext();
    if (!ctx || !record) return false;
    if (ctx.state === "suspended") {
      deps.onWake?.();
      ctx.resume?.().catch(() => {});
    }
    pendingAngle += deltaAngle;
    pendingDt += Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
    if (pendingDt < MIN_SLICE_SEC) return true; // not enough time has passed to play: keep adding
    const { nextPosSec, slice } = planSlice(position, pendingAngle, pendingDt, record.length / recordRate);
    pendingAngle = 0;
    pendingDt = 0;
    position = nextPosSec;
    if (slice) playSlice(ctx, slice);
    return true;
  }

  return {
    /** Puts a record on the disc (mono samples). The needle goes back to the start. */
    setRecord(samples: Float32Array, sampleRate: number) {
      record = samples;
      recordRate = sampleRate;
      position = 0;
      pendingAngle = 0;
      pendingDt = 0;
    },
    hasRecord: () => record != null,
    /** A hand on the disc: any freewheel stops. */
    grab() {
      stopFreewheel();
      pendingAngle = 0;
      pendingDt = 0;
    },
    spin,
    /**
     * The hand lets go at `omega` radians per second: the disc keeps turning, slowing under friction, until it stops. `onTurn` is told each step's angle so the picture can follow.
     */
    release(omega: number, onTurn?: (deltaAngle: number) => void) {
      stopFreewheel();
      let speed = freewheelSpeed(omega, 0);
      if (speed === 0) return;
      let last: number | null = null;
      const tick = (nowMs: number) => {
        const dt = last == null ? 1 / 60 : Math.min(0.05, Math.max(0.001, (nowMs - last) / 1000));
        last = nowMs;
        speed = freewheelSpeed(speed, dt);
        if (speed === 0) {
          frame = null;
          return;
        }
        const delta = speed * dt;
        spin(delta, dt);
        onTurn?.(delta);
        frame = raf(tick);
      };
      frame = raf(tick);
    },
    /** Cuts everything off: the freewheel and any grain still sounding. */
    stop() {
      stopFreewheel();
      pendingAngle = 0;
      pendingDt = 0;
      while (live.length) {
        const g = live.shift();
        if (g) cut(g);
      }
    },
    /** For tests: the needle's position, how many grains sounded in all and how many are sounding now. */
    stats: () => ({ position, grains, live: live.length, spinning: frame != null }),
  };
}

export type PlatterPlayer = ReturnType<typeof createPlatterPlayer>;
