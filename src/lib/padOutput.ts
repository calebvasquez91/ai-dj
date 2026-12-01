// Where the DJ board's pad sounds come out. While a song is loaded the deck engine (components/DualDeckStage.tsx) owns the app's audio graph, and the pads play through its master gain, so
// they sit in the same mix as the music and follow the volume. The engine only exists while a song is loaded, so with nothing playing the pads use a small output of their own
// (made on the first press, which is a tap, so the browser lets it start). Decoded sounds are not tied to a context, so they carry over from one to the other.

interface PadOutput {
  ctx: AudioContext;
  master: GainNode;
}

let engine: PadOutput | null = null;
let fallback: PadOutput | null = null;
let fallbackVolume = 1;

/** The deck engine reports its audio graph when it builds it, and takes it back when it goes. */
export function setEngineOutput(ctx: AudioContext, master: GainNode): void {
  engine = { ctx, master };
}
export function clearEngineOutput(): void {
  engine = null;
}

/** The volume the pads' own output follows (the app's volume). */
export function setFallbackVolume(volume: number): void {
  fallbackVolume = volume;
  if (fallback) fallback.master.gain.value = volume;
}

/** Where a pad sound goes now: the deck engine's graph when there is one, else an output of the pads' own (made if need be). Null where Web Audio does not exist. */
export function getPadOutput(): PadOutput | null {
  if (engine) return engine;
  if (fallback) return fallback;
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    const ctx = new Ctor();
    const master = ctx.createGain();
    master.gain.value = fallbackVolume;
    master.connect(ctx.destination);
    fallback = { ctx, master };
  } catch {
    return null;
  }
  return fallback;
}
