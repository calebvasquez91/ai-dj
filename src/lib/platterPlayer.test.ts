import { describe, expect, it } from "vitest";
import { CUT_FADE_SEC, createPlatterPlayer, type PlatterAudioContext } from "./platterPlayer";
import { SECONDS_PER_TURN } from "./scratchPlatter";

function fake() {
  const sources: { buffer: { data: Float32Array }; rate: number; startedAt: number | null; stopped: boolean; stopAt: number | null; fadedTo: number | null; end: () => void }[] = [];
  const gainRamps: { to: number; at: number }[] = [];
  const now = 0;
  let suspended = false;
  let resumed = 0;
  let woken = 0;
  const ctx: PlatterAudioContext = {
    get currentTime() {
      return now;
    },
    sampleRate: 1000,
    get state() {
      return suspended ? "suspended" : "running";
    },
    resume: async () => {
      resumed++;
    },
    createBuffer: (_c, length) => {
      const data = new Float32Array(length);
      return { data, getChannelData: () => data } as never;
    },
    createGain: () => ({
      gain: {
        value: 1,
        cancelScheduledValues: () => undefined,
        setValueAtTime: () => undefined,
        linearRampToValueAtTime: (to: number, at: number) => {
          gainRamps.push({ to, at });
        },
      },
      connect: () => undefined,
      disconnect: () => undefined,
    }),
    createBufferSource() {
      let ended: () => void = () => undefined;
      const s = {
        buffer: { data: new Float32Array(0) } as { data: Float32Array },
        rate: 1,
        startedAt: null as number | null,
        stopped: false,
        stopAt: null as number | null,
        fadedTo: null as number | null,
        end: () => ended(),
      };
      sources.push(s);
      return {
        set buffer(b: unknown) {
          s.buffer = b as { data: Float32Array };
        },
        get buffer() {
          return s.buffer;
        },
        playbackRate: {
          set value(v: number) {
            s.rate = v;
          },
          get value() {
            return s.rate;
          },
        },
        connect: () => undefined,
        disconnect: () => undefined,
        start: (when?: number) => {
          s.startedAt = when ?? 0;
        },
        stop: (when?: number) => {
          s.stopped = true;
          s.stopAt = when ?? null;
        },
        addEventListener: (_t: "ended", l: () => void) => {
          ended = l;
        },
      };
    },
  };
  // a manual frame clock for the freewheel
  const frames: ((ms: number) => void)[] = [];
  const clock = { ms: 0 };
  const player = createPlatterPlayer({
    getContext: () => ctx,
    getDestination: () => ({}),
    getLevel: () => 0.5,
    onWake: () => woken++,
    requestFrame: (cb) => frames.push(cb),
    cancelFrame: (h) => {
      frames[h - 1] = () => undefined;
    },
  });
  return {
    player,
    sources,
    gainRamps,
    resumed: () => resumed,
    woken: () => woken,
    suspend: () => (suspended = true),
    runFrames: (n: number) => {
      for (let i = 0; i < n; i++) {
        const cb = frames.shift();
        if (!cb) break;
        clock.ms += 16.7;
        cb(clock.ms);
      }
    },
  };
}

const record = () => Float32Array.from({ length: 1800 }, (_, i) => i / 1800); // one turn at 1000 Hz

describe("the turntable disc's player", () => {
  it("plays nothing until a record is on and the audio is up", () => {
    const { player, sources } = fake();
    expect(player.spin(0.3, 0.016)).toBe(false);
    expect(sources).toHaveLength(0);
    player.setRecord(record(), 1000);
    expect(player.spin(0.3, 0.016)).toBe(true);
    expect(sources).toHaveLength(1);
  });

  it("plays a grain per move, at the speed it was turned, and moves the needle", () => {
    const { player, sources } = fake();
    player.setRecord(record(), 1000);
    const eighth = Math.PI / 4; // an eighth of a turn = 0.225 s of record
    player.spin(eighth, 0.06);
    expect(sources[0].rate).toBeCloseTo(0.225 / 0.06, 5);
    expect(sources[0].buffer.data).toHaveLength(225);
    expect(player.stats().position).toBeCloseTo(SECONDS_PER_TURN / 8, 5);
  });

  it("turned backwards it plays the record backwards", () => {
    const { player, sources } = fake();
    player.setRecord(record(), 1000);
    player.spin(Math.PI / 2, 0.05); // forwards: needle at 0.45 s
    player.spin(-Math.PI / 8, 0.016); // back an eighth of a turn
    const data = sources[1].buffer.data;
    const mid = Math.floor(data.length / 2);
    expect(data[mid + 3]).toBeLessThan(data[mid]); // falling along the grain: read backwards
  });

  it("plays nothing for a disc held still, but a bad pause does not matter", () => {
    const { player, sources } = fake();
    player.setRecord(record(), 1000);
    player.spin(0, 0.016);
    expect(sources).toHaveLength(0);
  });

  it("wakes a suspended audio context on a spin", () => {
    const { player, suspend, resumed, woken } = fake();
    player.setRecord(record(), 1000);
    player.spin(0.3, 0.016);
    expect(woken()).toBe(0);
    suspend();
    player.spin(0.3, 0.016);
    expect(resumed()).toBe(1);
    expect(woken()).toBe(1);
  });

  it("drops the oldest grains rather than piling up when moves come faster than they can play", () => {
    const { player, sources } = fake();
    player.setRecord(record(), 1000);
    for (let i = 0; i < 30; i++) player.spin(0.2, 0.016);
    expect(player.stats().live).toBeLessThanOrEqual(8);
    expect(sources.filter((s) => s.stopped).length).toBeGreaterThan(0);
  });

  it("adds up moves too short to play on their own and plays them as one at the true speed, instead of overlapping slow grains", () => {
    const { player, sources } = fake();
    player.setRecord(record(), 1000);
    // a fast pointer: 1 ms apart, each move a thousandth of a turn
    const step = (Math.PI * 2) / 1000;
    for (let i = 0; i < 4; i++) player.spin(step, 0.001);
    expect(sources).toHaveLength(1); // four 1 ms moves became one 4 ms grain
    const trueRate = (4 * step * SECONDS_PER_TURN) / (Math.PI * 2) / 0.004; // record seconds over real seconds
    expect(sources[0].rate).toBeCloseTo(trueRate, 5);
    expect(sources[0].rate).toBeCloseTo(1.8 / 1000 / 0.001, 5); // 1.8 s of record per turn: a thousandth of a turn per ms is 1.8x
  });

  it("holds the leftover of a move that was too short until the next one, and forgets it when the hand grabs the disc again", () => {
    const { player, sources } = fake();
    player.setRecord(record(), 1000);
    player.spin(0.01, 0.001);
    expect(sources).toHaveLength(0);
    player.grab(); // a new hold starts fresh
    player.spin(0.01, 0.001);
    player.spin(0.01, 0.001);
    expect(sources).toHaveLength(0);
    player.spin(0.01, 0.003);
    expect(sources).toHaveLength(1);
  });

  it("fades a grain it drops, over a few milliseconds, instead of stopping it mid-wave", () => {
    const { player, sources, gainRamps } = fake();
    player.setRecord(record(), 1000);
    for (let i = 0; i < 12; i++) player.spin(0.2, 0.016);
    expect(sources.filter((s) => s.stopped).length).toBeGreaterThan(0);
    expect(gainRamps.length).toBeGreaterThan(0);
    expect(gainRamps.every((r) => r.to === 0 && Math.abs(r.at - CUT_FADE_SEC) < 1e-9)).toBe(true); // time stands still in the fake: now + the fade
    const dropped = sources.find((s) => s.stopped)!;
    expect(dropped.stopAt).toBeGreaterThan(CUT_FADE_SEC);
  });

  it("frees a grain when it ends", () => {
    const { player, sources } = fake();
    player.setRecord(record(), 1000);
    player.spin(0.3, 0.016);
    expect(player.stats().live).toBe(1);
    sources[0].end();
    expect(player.stats().live).toBe(0);
  });

  it("a released disc keeps turning, slowing down, and stops by itself; each step tells the picture how far to turn", () => {
    const { player, runFrames } = fake();
    player.setRecord(record(), 1000);
    const turns: number[] = [];
    player.release(12, (d) => turns.push(d));
    expect(player.stats().spinning).toBe(true);
    runFrames(10);
    expect(turns.length).toBeGreaterThan(5);
    expect(turns[turns.length - 1]).toBeLessThan(turns[0]); // slower each step
    runFrames(2000);
    expect(player.stats().spinning).toBe(false); // it came to rest
    expect(turns.every((d) => d > 0)).toBe(true);
  });

  it("a disc let go of backwards freewheels backwards", () => {
    const { player, runFrames } = fake();
    player.setRecord(record(), 1000);
    const turns: number[] = [];
    player.release(-12, (d) => turns.push(d));
    runFrames(5);
    expect(turns.every((d) => d < 0)).toBe(true);
  });

  it("a release too slow to matter does not start a freewheel, and grabbing stops one", () => {
    const a = fake();
    a.player.setRecord(record(), 1000);
    a.player.release(0.1);
    expect(a.player.stats().spinning).toBe(false);
    const b = fake();
    b.player.setRecord(record(), 1000);
    b.player.release(12);
    expect(b.player.stats().spinning).toBe(true);
    b.player.grab();
    expect(b.player.stats().spinning).toBe(false);
  });

  it("stop() cuts the freewheel and every grain off", () => {
    const { player, sources } = fake();
    player.setRecord(record(), 1000);
    player.spin(0.3, 0.016);
    player.release(12);
    player.stop();
    expect(player.stats().spinning).toBe(false);
    expect(player.stats().live).toBe(0);
    expect(sources[0].stopped).toBe(true);
    expect(sources[0].stopAt).toBeGreaterThan(CUT_FADE_SEC); // stopped after a short fade, not on the spot
  });

  it("a new record puts the needle back at the start", () => {
    const { player } = fake();
    player.setRecord(record(), 1000);
    player.spin(Math.PI, 0.05);
    expect(player.stats().position).toBeGreaterThan(0);
    player.setRecord(record(), 1000);
    expect(player.stats().position).toBe(0);
  });
});
