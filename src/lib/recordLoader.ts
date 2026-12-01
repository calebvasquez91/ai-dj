// Decides which record is on the DJ board's turntable disc and keeps the board told what is really on it. Asked for an FX sound it decodes it and mixes it to mono; when it cannot (the sound will not
// load), or is not asked for (none dropped, or one the playlist may not use), the disc has the built-in record. A newer request wins over an older one still decoding. Pure: the decoding, the built-in record
// and the player are handed in, so it is tested without a browser (components/DjBoardAudio.tsx hands in the real ones).
import { mixToMono } from "@/lib/scratchPlatter";

/** What the disc is doing about the record it was asked for. */
export type RecordStatus = "ready" | "loading" | "failed";

export interface RecordLoaderDeps {
  /** Fetches and decodes a sound: its channels and sample rate. */
  decode: (url: string) => Promise<{ channels: Float32Array[]; sampleRate: number }>;
  /** The built-in record, or null while there is no audio output to size it for. */
  builtIn: () => { samples: Float32Array; sampleRate: number } | null;
  /** Puts a record on the disc. */
  setRecord: (samples: Float32Array, sampleRate: number) => void;
  /** Tells the board what is on the disc (a sound's id, or null for the built-in record) and how the request for the record asked for is going. */
  onStatus: (inUse: string | null, status: RecordStatus) => void;
}

export function createRecordLoader(deps: RecordLoaderDeps) {
  let loaded: string | null | undefined; // what is on the disc: a sound's id, null for the built-in record, undefined for nothing yet
  let request = 0;

  return {
    /** Makes the disc's record the sound `want` (null: the built-in record). Settles once the disc has it, or has fallen back. */
    async sync(want: { id: string; url: string } | null): Promise<void> {
      const id = want?.id ?? null;
      if (loaded === id) return;
      const mine = ++request;
      if (want) {
        deps.onStatus(loaded ?? null, "loading");
        try {
          const sound = await deps.decode(want.url);
          if (mine !== request) return; // a newer request came in while this one decoded
          deps.setRecord(mixToMono(sound.channels), sound.sampleRate);
          loaded = id;
          deps.onStatus(id, "ready");
          return;
        } catch {
          // a sound that will not load: the disc has the built-in record
        }
      }
      if (mine !== request) return;
      const builtIn = deps.builtIn();
      if (!builtIn) return;
      deps.setRecord(builtIn.samples, builtIn.sampleRate);
      loaded = null;
      deps.onStatus(null, want ? "failed" : "ready");
    },
  };
}
