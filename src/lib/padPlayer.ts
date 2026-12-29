// Plays the DJ board's pads. A pad is NOT a start/stop switch: every press starts its sound again from the beginning (the sound still playing is cut off with a very short fade so there is no
// click), so pressing it over and over is the stutter, and the sound simply finishes when the person stops pressing. Each pad has one voice at a time. The sounds are decoded ahead of time when
// they are put on a pad, so a press does not wait for a download. Written against a minimal audio-context shape so it can be tested without a browser; the deck engine hands it the real one.

/** The few parts of a Web Audio context the pad player uses. */
export interface PadAudioContext {
  readonly currentTime: number;
  readonly state?: string;
  resume?: () => Promise<void>;
  createGain(): PadGainNode;
  createBufferSource(): PadBufferSource;
}
export interface PadParam {
  value: number;
  cancelScheduledValues(t: number): void;
  setValueAtTime(v: number, t: number): void;
  linearRampToValueAtTime(v: number, t: number): void;
}
export interface PadGainNode {
  gain: PadParam;
  connect(to: unknown): unknown;
  disconnect(): void;
}
export interface PadBufferSource {
  buffer: unknown;
  connect(to: unknown): unknown;
  disconnect(): void;
  start(when?: number): void;
  stop(when?: number): void;
  addEventListener(type: "ended", listener: () => void): void;
}

/** How long the sound a press replaces takes to fade out, seconds: short enough that the restart is instant to the ear, long enough that cutting a waveform mid-cycle does not click. */
export const RETRIGGER_FADE_SEC = 0.006;

/** How many decoded sounds are kept besides the ones on pads (sounds only tried from the list). */
export const PREVIEW_CACHE = 3;

/** A tap on a list row plays at most this long, seconds (the FX Library panel's own preview limit): a loop or a background sound that runs for minutes is only sampled. */
export const PREVIEW_MAX_SEC = 5;
/** How long the end of a cut-off preview fades, seconds. */
const PREVIEW_END_FADE_SEC = 0.15;

export interface PadPlayerDeps {
  /** The live audio context, or null while the graph is not up. */
  getContext: () => PadAudioContext | null;
  /** Where the sound goes (the master gain). */
  getDestination: () => unknown;
  /** The gain a sound plays at (the FX slider's level). Read on each press so the slider applies at once. */
  getLevel: () => number;
  /** Fetches and decodes a sound file. */
  decode: (url: string) => Promise<unknown>;
  /** Called just before a stopped audio context is woken for this sound, so the deck engine does not take it for the system giving the audio back. */
  onWake?: () => void;
}

export type PadPressResult = "played" | "no-audio" | "failed" | "superseded";

interface Voice {
  source: PadBufferSource;
  gain: PadGainNode;
}

export function createPadPlayer(deps: PadPlayerDeps) {
  const buffers = new Map<string, unknown>(); // fx id -> decoded sound (insertion order = age)
  const loading = new Map<string, Promise<unknown | null>>();
  const voices = new Map<string, Voice>(); // "pad:0" ... or "preview"
  const presses = new Map<string, number>(); // the newest press of each voice slot: a press that finds a newer one gone ahead of it (it waited for the decode) does not play

  /** Decodes a sound once (a second caller shares the first one's download). Resolves null when it cannot be decoded. */
  function load(fxId: string, url: string): Promise<unknown | null> {
    if (buffers.has(fxId)) return Promise.resolve(buffers.get(fxId) ?? null);
    const pending = loading.get(fxId);
    if (pending) return pending;
    const p = deps
      .decode(url)
      .then((b) => {
        buffers.set(fxId, b);
        return b;
      })
      .catch(() => null)
      .finally(() => loading.delete(fxId));
    loading.set(fxId, p);
    return p;
  }

  /** Keeps the sounds on pads decoded for good, and the last few tried from the list; lets the rest go. */
  function retain(padIds: readonly (string | null)[]): void {
    const keep = new Set(padIds.filter((id): id is string => id != null));
    const others = [...buffers.keys()].filter((id) => !keep.has(id));
    for (const id of others.slice(0, Math.max(0, others.length - PREVIEW_CACHE))) buffers.delete(id);
  }

  /** Fades one slot's sound out and stops it. */
  function stopSlot(slot: string, fadeSec = RETRIGGER_FADE_SEC): void {
    const voice = voices.get(slot);
    if (!voice) return;
    voices.delete(slot);
    const ctx = deps.getContext();
    try {
      if (!ctx || fadeSec <= 0) {
        voice.source.stop();
        return;
      }
      const now = ctx.currentTime;
      voice.gain.gain.cancelScheduledValues(now);
      voice.gain.gain.setValueAtTime(voice.gain.gain.value, now);
      voice.gain.gain.linearRampToValueAtTime(0, now + fadeSec);
      voice.source.stop(now + fadeSec + 0.005);
    } catch {
      // already stopped: harmless
    }
  }

  function startVoice(slot: string, ctx: PadAudioContext, buffer: unknown): void {
    stopSlot(slot);
    const destination = deps.getDestination();
    if (!destination) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = deps.getLevel();
    source.connect(gain);
    gain.connect(destination);
    const voice: Voice = { source, gain };
    voices.set(slot, voice);
    source.addEventListener("ended", () => {
      if (voices.get(slot) === voice) voices.delete(slot);
      try {
        source.disconnect();
        gain.disconnect();
      } catch {
        // already disconnected: harmless
      }
    });
    source.start(ctx.currentTime);
  }

  /** Plays `slot`'s sound from the top now. With the sound not decoded yet it waits for it, and plays only if no newer press of the same slot came in meanwhile. */
  async function press(slot: string, fxId: string, url: string): Promise<PadPressResult> {
    const ctx = deps.getContext();
    if (!ctx) return "no-audio";
    const mine = (presses.get(slot) ?? 0) + 1;
    presses.set(slot, mine);
    if (ctx.state === "suspended") {
      deps.onWake?.();
      ctx.resume?.().catch(() => {});
    }
    const ready = buffers.get(fxId);
    const buffer = ready ?? (await load(fxId, url));
    if (presses.get(slot) !== mine) return "superseded";
    if (!buffer) return "failed";
    const live = deps.getContext();
    if (!live) return "no-audio";
    startVoice(slot, live, buffer);
    return "played";
  }

  return {
    /** Decodes a sound ahead of its first press. */
    load,
    retain,
    /** A press of pad `index`. */
    pressPad: (index: number, fxId: string, url: string) => press(`pad:${index}`, fxId, url),
    /** A tap on a list row: plays it, on its own slot (replacing the last preview), for at most PREVIEW_MAX_SEC. */
    async preview(fxId: string, url: string): Promise<PadPressResult> {
      const result = await press("preview", fxId, url);
      if (result === "played") {
        const voice = voices.get("preview");
        setTimeout(() => {
          if (voice && voices.get("preview") === voice) stopSlot("preview", PREVIEW_END_FADE_SEC); // not if a newer preview has replaced it
        }, PREVIEW_MAX_SEC * 1000);
      }
      return result;
    },
    /** Cuts one pad's sound off, or all of them (and the preview) with no index. */
    stop(index?: number | null) {
      if (index == null) {
        for (const slot of [...voices.keys()]) stopSlot(slot);
        return;
      }
      presses.set(`pad:${index}`, (presses.get(`pad:${index}`) ?? 0) + 1); // a press still waiting on its download must not start after this
      stopSlot(`pad:${index}`);
    },
    /** For tests: how many voices are sounding and how many sounds are decoded. */
    stats: () => ({ voices: voices.size, decoded: buffers.size }),
  };
}
