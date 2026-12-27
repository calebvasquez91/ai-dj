import { afterEach, describe, expect, it, vi } from "vitest";
import { PREVIEW_CACHE, PREVIEW_MAX_SEC, RETRIGGER_FADE_SEC, createPadPlayer, type PadAudioContext, type PadBufferSource, type PadGainNode } from "./padPlayer";

/** A fake audio context that records what the player does to it. */
function fakeAudio() {
  const log: string[] = [];
  const sources: (PadBufferSource & { started: number | null; stoppedAt: number | null; buffer: unknown; fireEnded: () => void })[] = [];
  const gains: (PadGainNode & { events: string[] })[] = [];
  let now = 0;
  const ctx: PadAudioContext = {
    get currentTime() {
      return now;
    },
    state: "running",
    createGain() {
      const events: string[] = [];
      const g = {
        events,
        gain: {
          value: 1,
          cancelScheduledValues: (t: number) => events.push(`cancel@${t}`),
          setValueAtTime: (v: number, t: number) => events.push(`set ${v}@${t}`),
          linearRampToValueAtTime: (v: number, t: number) => events.push(`ramp ${v}@${t}`),
        },
        connect: () => undefined,
        disconnect: () => undefined,
      };
      gains.push(g);
      return g;
    },
    createBufferSource() {
      let endedListener: () => void = () => undefined;
      const s = {
        buffer: null as unknown,
        started: null as number | null,
        stoppedAt: null as number | null,
        connect: () => undefined,
        disconnect: () => undefined,
        start(when?: number) {
          s.started = when ?? 0;
          log.push(`start ${String(s.buffer)}@${s.started}`);
        },
        stop(when?: number) {
          s.stoppedAt = when ?? now;
          log.push(`stop ${String(s.buffer)}@${s.stoppedAt}`);
        },
        addEventListener(_t: "ended", l: () => void) {
          endedListener = l;
        },
        fireEnded: () => endedListener(),
      };
      sources.push(s);
      return s;
    },
  };
  return { ctx, log, sources, gains, setTime: (t: number) => (now = t) };
}

function makePlayer(opts: { decodeDelay?: boolean; failUrls?: string[]; onWake?: () => void } = {}) {
  const audio = fakeAudio();
  const decoded: string[] = [];
  const waiting: (() => void)[] = [];
  let ctx: PadAudioContext | null = audio.ctx;
  const player = createPadPlayer({
    getContext: () => ctx,
    getDestination: () => ({}),
    getLevel: () => 0.7,
    onWake: opts.onWake,
    decode: (url) =>
      new Promise((resolve, reject) => {
        decoded.push(url);
        const finish = () => (opts.failUrls?.includes(url) ? reject(new Error("bad file")) : resolve(`buf:${url}`));
        if (opts.decodeDelay) waiting.push(finish);
        else finish();
      }),
  });
  return { player, audio, decoded, waiting, setTime: audio.setTime, dropContext: () => (ctx = null) };
}

describe("a pad press (the stutter)", () => {
  it("plays the sound now, at the FX level", async () => {
    const { player, audio } = makePlayer();
    expect(await player.pressPad(0, "fx", "u1")).toBe("played");
    expect(audio.log).toEqual(["start buf:u1@0"]);
    expect(audio.gains[0].gain.value).toBe(0.7);
  });

  it("starts the sound over on every press, fading the one still playing out so there is no click: pressing again and again is the stutter", async () => {
    const { player, audio, setTime } = makePlayer();
    await player.pressPad(0, "fx", "u1");
    setTime(0.1);
    await player.pressPad(0, "fx", "u1");
    setTime(0.2);
    await player.pressPad(0, "fx", "u1");
    expect(audio.sources).toHaveLength(3);
    // the first two were faded to nothing over RETRIGGER_FADE_SEC and stopped just after; each press then started a fresh one
    expect(audio.gains[0].events).toContain(`ramp 0@${0.1 + RETRIGGER_FADE_SEC}`);
    expect(audio.gains[1].events).toContain(`ramp 0@${0.2 + RETRIGGER_FADE_SEC}`);
    expect(audio.sources[0].stoppedAt).toBeCloseTo(0.1 + RETRIGGER_FADE_SEC + 0.005, 6);
    expect(audio.sources[1].stoppedAt).toBeCloseTo(0.2 + RETRIGGER_FADE_SEC + 0.005, 6);
    expect(audio.sources[2].stoppedAt).toBeNull();
    expect(audio.sources.map((s) => s.started)).toEqual([0, 0.1, 0.2]);
    expect(player.stats().voices).toBe(1); // one voice per pad, however many presses
  });

  it("is not a toggle: a press while the sound plays never stops it without starting it again", async () => {
    const { player, audio } = makePlayer();
    await player.pressPad(0, "fx", "u1");
    await player.pressPad(0, "fx", "u1");
    expect(audio.log.filter((l) => l.startsWith("start")).length).toBe(2);
    expect(audio.sources[1].stoppedAt).toBeNull();
  });

  it("keeps each pad's voice apart: pressing pad 1 does not cut pad 0 off", async () => {
    const { player, audio } = makePlayer();
    await player.pressPad(0, "fx-a", "ua");
    await player.pressPad(1, "fx-b", "ub");
    expect(audio.sources[0].stoppedAt).toBeNull();
    expect(player.stats().voices).toBe(2);
  });

  it("lets the sound finish when the person stops pressing, and frees its voice", async () => {
    const { player, audio } = makePlayer();
    await player.pressPad(0, "fx", "u1");
    audio.sources[0].fireEnded();
    expect(player.stats().voices).toBe(0);
  });

  it("waits for a sound that is still decoding, then plays it once; presses that came in meanwhile are dropped so only the newest sounds", async () => {
    const { player, audio, waiting } = makePlayer({ decodeDelay: true });
    const first = player.pressPad(0, "fx", "u1");
    const second = player.pressPad(0, "fx", "u1");
    const third = player.pressPad(0, "fx", "u1");
    waiting.forEach((finish) => finish());
    expect(await first).toBe("superseded");
    expect(await second).toBe("superseded");
    expect(await third).toBe("played");
    expect(audio.sources).toHaveLength(1);
  });

  it("decodes a sound once, however many presses and loads ask for it", async () => {
    const { player, decoded } = makePlayer();
    await Promise.all([player.load("fx", "u1"), player.load("fx", "u1")]);
    await player.pressPad(0, "fx", "u1");
    await player.pressPad(1, "fx", "u1");
    expect(decoded).toEqual(["u1"]);
  });

  it("reports a sound that cannot be decoded as failed, and plays nothing", async () => {
    const { player, audio } = makePlayer({ failUrls: ["bad"] });
    expect(await player.pressPad(0, "fx", "bad")).toBe("failed");
    expect(audio.sources).toHaveLength(0);
    expect(await player.pressPad(0, "fx", "bad")).toBe("failed"); // and it tries again next time rather than remembering the failure
  });

  it("says no-audio while the audio graph is not up", async () => {
    const { player, dropContext } = makePlayer();
    dropContext();
    expect(await player.pressPad(0, "fx", "u1")).toBe("no-audio");
  });

  it("wakes a suspended audio context on a press (a press is a tap, which browsers allow to start audio)", async () => {
    const { player, audio } = makePlayer();
    let resumed = 0;
    (audio.ctx as { state: string }).state = "suspended";
    audio.ctx.resume = async () => {
      resumed++;
    };
    await player.pressPad(0, "fx", "u1");
    expect(resumed).toBe(1);
  });

  it("says so before waking a suspended context, and only then", async () => {
    const order: string[] = [];
    const { player, audio } = makePlayer({ onWake: () => order.push("onWake") });
    audio.ctx.resume = async () => void order.push("resume");
    await player.pressPad(0, "fx", "u1");
    expect(order).toEqual([]);
    (audio.ctx as { state: string }).state = "suspended";
    await player.pressPad(0, "fx", "u1");
    expect(order).toEqual(["onWake", "resume"]);
  });
});

describe("stopping, previewing and what is kept", () => {
  it("stop(index) cuts that pad's sound off with the short fade, and leaves the others", async () => {
    const { player, audio } = makePlayer();
    await player.pressPad(0, "fx-a", "ua");
    await player.pressPad(1, "fx-b", "ub");
    player.stop(0);
    expect(audio.sources[0].stoppedAt).not.toBeNull();
    expect(audio.sources[1].stoppedAt).toBeNull();
    expect(player.stats().voices).toBe(1);
  });

  it("stop() with no pad cuts everything off, and a press still waiting for its download does not start afterwards", async () => {
    const { player, audio, waiting } = makePlayer({ decodeDelay: true });
    const pending = player.pressPad(2, "fx", "u1");
    player.stop(2);
    waiting.forEach((finish) => finish());
    expect(await pending).toBe("superseded");
    expect(audio.sources).toHaveLength(0);
    const second = makePlayer();
    await second.player.pressPad(0, "fx-a", "ua");
    await second.player.preview("fx-b", "ub");
    second.player.stop();
    expect(second.player.stats().voices).toBe(0);
  });

  it("a preview has its own slot, so it does not cut a pad off, and the next preview replaces it", async () => {
    const { player, audio } = makePlayer();
    await player.pressPad(0, "fx-a", "ua");
    await player.preview("fx-b", "ub");
    expect(audio.sources[0].stoppedAt).toBeNull();
    await player.preview("fx-c", "uc");
    expect(audio.sources[1].stoppedAt).not.toBeNull();
    expect(player.stats().voices).toBe(2);
  });

  describe("a preview is only a sample", () => {
    afterEach(() => vi.useRealTimers());

    it("fades out after PREVIEW_MAX_SEC, so a loop that runs for minutes does not play on", async () => {
      vi.useFakeTimers();
      const { player, audio } = makePlayer();
      await player.preview("fx", "u1");
      expect(player.stats().voices).toBe(1);
      vi.advanceTimersByTime(PREVIEW_MAX_SEC * 1000 - 1);
      expect(audio.sources[0].stoppedAt).toBeNull();
      vi.advanceTimersByTime(2);
      expect(audio.sources[0].stoppedAt).not.toBeNull();
      expect(player.stats().voices).toBe(0);
    });

    it("does not cut a newer preview short when an older one's time is up", async () => {
      vi.useFakeTimers();
      const { player, audio, setTime } = makePlayer();
      await player.preview("fx-a", "ua");
      vi.advanceTimersByTime(3000);
      setTime(3);
      await player.preview("fx-b", "ub"); // replaces the first
      vi.advanceTimersByTime(2500); // the first one's 5 s is up; the second has played 2.5 s
      expect(audio.sources[1].stoppedAt).toBeNull();
      vi.advanceTimersByTime(2600);
      expect(audio.sources[1].stoppedAt).not.toBeNull();
    });

    it("never touches a pad's sound", async () => {
      vi.useFakeTimers();
      const { player, audio } = makePlayer();
      await player.pressPad(0, "fx-a", "ua");
      await player.preview("fx-b", "ub");
      vi.advanceTimersByTime(PREVIEW_MAX_SEC * 1000 + 100);
      expect(audio.sources[0].stoppedAt).toBeNull();
    });
  });

  it("retain() keeps the sounds on pads decoded and lets older tried sounds go beyond a few", async () => {
    const { player } = makePlayer();
    for (const id of ["pad-sound", "t1", "t2", "t3", "t4", "t5"]) await player.load(id, `u-${id}`);
    player.retain(["pad-sound", null, null, null]);
    expect(player.stats().decoded).toBe(1 + PREVIEW_CACHE);
  });
});
