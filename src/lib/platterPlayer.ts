// Plays the DJ board's turntable disc. The disc's moves (lib/scratchPlatter.ts) arrive as "the disc turned this far in this long"; each one is played as a short grain cut from the record, forwards or
// backwards, at the speed it was turned. When the person lets go of a spinning disc it keeps turning and slows down by itself (a freewheeling platter). Written against a minimal audio-context shape so it
// can be tested without a browser; components/DjBoardAudio.tsx hands it the real one. It is a separate voice from the pads and from the Auto DJ's own scratches (lib/scratchAudio.ts), which it never touches.
import { extractSlice, freewheelSpeed, planSlice, type Slice } from "@/lib/scratchPlatter";

export interface PlatterAudioContext {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly state?: string;
  resume?: () => Promise<void>;
  createBuffer(channels: number, length: number, sampleRate: number): { getChannelData(channel: number): Float32Array };
  createGain(): { gain: { value: number }; connect(to: unknown): unknown; disconnect(): void };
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
  /** Frame scheduling for the freewheel; the browser's by default. */
  requestFrame?: (callback: (nowMs: number) => void) => number;
  cancelFrame?: (handle: number) => void;
}

/** Most grains sounding at once; a burst of fast moves drops the oldest rather than piling up. */
const MAX_LIVE_GRAINS = 8;

export function createPlatterPlayer(deps: PlatterDeps) {
  let record: Float32Array | null = null;
  let recordRate = 44100;
  let position = 0; // the needle, seconds along the record
  const live: { source: { stop(when?: number): void; disconnect(): void }; gain: { disconnect(): void } }[] = [];
  let frame: number | null = null;
  let grains = 0;
  const raf = deps.requestFrame ?? ((cb) => requestAnimationFrame(cb));
  const caf = deps.cancelFrame ?? ((h) => cancelAnimationFrame(h));

  function stopFreewheel() {
    if (frame != null) caf(frame);
    frame = null;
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
    const grain = { source, gain };
    live.push(grain);
    while (live.length > MAX_LIVE_GRAINS) {
      const old = live.shift();
      try {
        old?.source.stop();
      } catch {
        // already ended
      }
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
    if (ctx.state === "suspended") ctx.resume?.().catch(() => {});
    const { nextPosSec, slice } = planSlice(position, deltaAngle, dtSec, record.length / recordRate);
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
    },
    hasRecord: () => record != null,
    /** A hand on the disc: any freewheel stops. */
    grab: stopFreewheel,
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
      while (live.length) {
        const g = live.shift();
        try {
          g?.source.stop();
        } catch {
          // already ended
        }
      }
    },
    /** For tests: the needle's position, how many grains sounded in all and how many are sounding now. */
    stats: () => ({ position, grains, live: live.length, spinning: frame != null }),
  };
}

export type PlatterPlayer = ReturnType<typeof createPlatterPlayer>;
