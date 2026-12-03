import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "./store";
import type { Track } from "@/types/music";

const song = (id: string): Track => ({ id, title: id, artist: id, durationSec: 200, addedAt: 0, source: "local", sourceUrl: `x/${id}` }) as Track;
const [a, twin, b, c] = [song("a"), song("twin"), song("b"), song("c")];
const bridge = { aId: "a", twinId: "twin", bId: "b", holdBars: 4, morphStartSec: null, twinUrl: "x/twin", twinWasAfter: null };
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

describe("takeBackTwin: undoing the bridge's move of the twin", () => {
  it("takes out a twin the bridge brought in", () => {
    useStore.setState({ queue: [twin, b, c] });
    useStore.getState().takeBackTwin("twin", null);
    expect(useStore.getState().queue.map((t) => t.id)).toEqual(["b", "c"]);
  });

  it("puts a twin that was already queued back behind the same song, even after Previous added one in front", () => {
    useStore.setState({ queue: [a, twin, b, c] });
    useStore.getState().takeBackTwin("twin", "b");
    expect(useStore.getState().queue.map((t) => t.id)).toEqual(["a", "b", "twin", "c"]);
  });

  it("keeps it at the end when that song has left the queue, so it is not lost", () => {
    useStore.setState({ queue: [twin, c] });
    useStore.getState().takeBackTwin("twin", "b");
    expect(useStore.getState().queue.map((t) => t.id)).toEqual(["c", "twin"]);
  });

  it("does nothing once the twin has left the queue", () => {
    useStore.setState({ queue: [b, c] });
    useStore.getState().takeBackTwin("twin", "b");
    expect(useStore.getState().queue.map((t) => t.id)).toEqual(["b", "c"]);
  });
});

describe("a new queue ends a bridge", () => {
  it("playing a list, or setting the queue, leaves no bridge behind", () => {
    useStore.getState().setTwinBridge(bridge);
    useStore.getState().playTrackList([a, b, c], 0);
    expect(useStore.getState().twinBridge).toBeNull();
    useStore.getState().setTwinBridge(bridge);
    useStore.getState().setQueue([c]);
    expect(useStore.getState().twinBridge).toBeNull();
  });

  it("running out of queue ends it too", () => {
    useStore.setState({ currentTrack: a, queue: [], shuffleSession: null });
    useStore.getState().setTwinBridge(bridge);
    useStore.getState().next();
    expect(useStore.getState().twinBridge).toBeNull();
  });
});
