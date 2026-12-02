import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "./store";
import type { Track } from "@/types/music";

const song = (id: string): Track => ({ id, title: id, artist: id, durationSec: 200, addedAt: 0, source: "local", sourceUrl: `x/${id}` }) as Track;
const [a, twin, b, c] = [song("a"), song("twin"), song("b"), song("c")];
const bridge = { aId: "a", twinId: "twin", bId: "b", holdBars: 4, morphStartSec: null, twinUrl: "x/twin" };
const initial = useStore.getState();

beforeEach(() => {
  useStore.setState(initial, true);
  useStore.setState({ currentTrack: a, queue: [twin, b, c], shuffleSession: { pool: [a, b, c], unplayedIds: ["c"] } });
});
afterEach(() => vi.unstubAllGlobals());

describe("shuffle's AI pick and an instrumental bridge", () => {
  it("asks for no pick while the bridge owns the front of the queue", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ trackId: "c" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    useStore.getState().setTwinBridge(bridge);
    await useStore.getState().requestAiNextPick();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(useStore.getState().queue.map((t) => t.id)).toEqual(["twin", "b", "c"]);
  });

  it("drops a pick that answers after the bridge was set up, leaving the queue as the bridge put it", async () => {
    useStore.setState({ queue: [b, c] });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        useStore.getState().setTwinBridge(bridge);
        useStore.getState().insertNext(twin);
        return new Response(JSON.stringify({ trackId: "c" }), { status: 200 });
      })
    );
    await useStore.getState().requestAiNextPick();
    expect(useStore.getState().queue.map((t) => t.id)).toEqual(["twin", "b", "c"]);
    expect(useStore.getState().aiNextPickLoading).toBe(false);
  });

  it("picks as usual once the next song is playing", async () => {
    useStore.setState({ currentTrack: b, queue: [a, c] });
    useStore.getState().setTwinBridge(bridge);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ trackId: "c" }), { status: 200 })));
    await useStore.getState().requestAiNextPick();
    expect(useStore.getState().queue[0].id).toBe("c");
  });
});

describe("insertNext", () => {
  it("puts the track first and never leaves it queued twice", () => {
    useStore.setState({ queue: [b, c, twin] });
    useStore.getState().insertNext(twin);
    expect(useStore.getState().queue.map((t) => t.id)).toEqual(["twin", "b", "c"]);
  });
});
