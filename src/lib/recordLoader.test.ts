import { describe, expect, it } from "vitest";
import { createRecordLoader, type RecordStatus } from "./recordLoader";

function make(opts: { failUrls?: string[]; noOutput?: boolean } = {}) {
  const calls: string[] = [];
  const statuses: [string | null, RecordStatus][] = [];
  const waiting = new Map<string, () => void>();
  const records: { samples: number[]; rate: number }[] = [];
  const loader = createRecordLoader({
    decode: (url) =>
      new Promise((resolve, reject) => {
        calls.push(url);
        const finish = () => (opts.failUrls?.includes(url) ? reject(new Error("bad")) : resolve({ channels: [Float32Array.from([1, 0]), Float32Array.from([0, 0])], sampleRate: 44100 }));
        waiting.set(url, finish);
      }),
    builtIn: () => (opts.noOutput ? null : { samples: Float32Array.from([9, 9]), sampleRate: 48000 }),
    setRecord: (samples, rate) => records.push({ samples: Array.from(samples), rate }),
    onStatus: (id, status) => statuses.push([id, status]),
  });
  return { loader, calls, statuses, records, finish: (url: string) => waiting.get(url)?.() };
}

describe("the record on the turntable disc", () => {
  it("puts the built-in record on the disc when no sound is asked for, and says so", async () => {
    const { loader, records, statuses } = make();
    await loader.sync(null);
    expect(records).toEqual([{ samples: [9, 9], rate: 48000 }]);
    expect(statuses).toEqual([[null, "ready"]]);
  });

  it("decodes a sound, mixes it to mono, puts it on the disc and reports it ready, saying it is loading while it decodes", async () => {
    const { loader, records, statuses, finish } = make();
    const pending = loader.sync({ id: "fx", url: "u" });
    expect(statuses).toEqual([[null, "loading"]]);
    finish("u");
    await pending;
    expect(records).toEqual([{ samples: [0.5, 0], rate: 44100 }]);
    expect(statuses.at(-1)).toEqual(["fx", "ready"]);
  });

  it("falls back to the built-in record and says the sound failed when it cannot be decoded", async () => {
    const { loader, records, statuses, finish } = make({ failUrls: ["bad"] });
    const pending = loader.sync({ id: "fx", url: "bad" });
    finish("bad");
    await pending;
    expect(records).toEqual([{ samples: [9, 9], rate: 48000 }]);
    expect(statuses.at(-1)).toEqual([null, "failed"]);
  });

  it("does nothing when the record asked for is already on the disc, and tries a failed sound again next time", async () => {
    const { loader, calls, finish } = make({ failUrls: ["bad"] });
    const a = loader.sync({ id: "fx", url: "u" });
    finish("u");
    await a;
    await loader.sync({ id: "fx", url: "u" });
    expect(calls).toEqual(["u"]); // not decoded twice
    const b = loader.sync({ id: "x", url: "bad" });
    finish("bad");
    await b;
    const c = loader.sync({ id: "x", url: "bad" });
    finish("bad");
    await c;
    expect(calls.filter((u) => u === "bad")).toHaveLength(2);
  });

  it("lets a newer request win: a sound that finishes decoding after a newer one was asked for is not put on the disc", async () => {
    const { loader, records, statuses, finish } = make();
    const slow = loader.sync({ id: "old", url: "slow" });
    const fast = loader.sync({ id: "new", url: "fast" });
    finish("fast");
    await fast;
    finish("slow");
    await slow;
    expect(records).toHaveLength(1);
    expect(statuses.at(-1)).toEqual(["new", "ready"]);
  });

  it("a request for the built-in record while a sound decodes cancels that sound", async () => {
    const { loader, records, finish } = make();
    const sound = loader.sync({ id: "fx", url: "u" });
    await loader.sync(null);
    finish("u");
    await sound;
    expect(records).toEqual([{ samples: [9, 9], rate: 48000 }]); // only the built-in record, never the sound
  });

  it("puts nothing on the disc, and reports nothing, while there is no audio output to size the built-in record for", async () => {
    const { loader, records } = make({ noOutput: true });
    await loader.sync(null);
    expect(records).toHaveLength(0);
  });
});
