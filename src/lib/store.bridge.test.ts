import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "./store";
import type { Track } from "@/types/music";

const song = (id: string): Track => ({ id, title: id, artist: id, durationSec: 200, addedAt: 0, source: "local", sourceUrl: `x/${id}` }) as Track;
const [a, twin, b, c] = [song("a"), song("twin"), song("b"), song("c")];
const bridge = { aId: "a", twinId: "twin", bId: "b", holdBars: 4, twinBpm: 100, morphStartSec: null, twinUrl: "x/twin", twinWasAfter: null };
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
  it("moves a queued copy to the front rather than adding another", () => {
    useStore.setState({ queue: [b, c, twin] });
    useStore.getState().insertNext(twin);
    expect(useStore.getState().queue.map((t) => t.id)).toEqual(["twin", "b", "c"]);
  });

  it("leaves a second copy the person queued where it is", () => {
    useStore.setState({ queue: [b, twin, c, twin] });
    useStore.getState().insertNext(twin);
    expect(useStore.getState().queue.map((t) => t.id)).toEqual(["twin", "b", "c", "twin"]);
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

  it("takes only the bridge's copy, not one the person added to the queue after it", () => {
    useStore.setState({ queue: [twin, b, c] });
    useStore.getState().enqueue(twin);
    useStore.getState().takeBackTwin("twin", null);
    expect(useStore.getState().queue.map((t) => t.id)).toEqual(["b", "c", "twin"]);
  });

  it("does nothing once the twin has left the queue", () => {
    useStore.setState({ queue: [b, c] });
    useStore.getState().takeBackTwin("twin", "b");
    expect(useStore.getState().queue.map((t) => t.id)).toEqual(["b", "c"]);
  });
});

describe("moving on from the instrumental", () => {
  it("keeps the bridge while the instrumental starts", () => {
    useStore.getState().setTwinBridge(bridge);
    useStore.getState().next();
    expect(useStore.getState().twinBridge).toEqual(bridge);
  });

  it("ends it as the queue moves off the instrumental, however quickly, even with its hold never timed", () => {
    useStore.setState({ queue: [twin, b, twin], shuffleSession: null });
    useStore.getState().setTwinBridge(bridge);
    useStore.getState().next();
    useStore.getState().next();
    expect(useStore.getState().currentTrack?.id).toBe("b");
    expect(useStore.getState().twinBridge).toBeNull();
    expect(useStore.getState().queue.map((t) => t.id)).toEqual(["twin"]); // the person's own copy
  });

  it("keeps it when the queue moves on past another song", () => {
    useStore.setState({ queue: [b, twin] });
    useStore.getState().setTwinBridge(bridge);
    useStore.getState().next();
    expect(useStore.getState().twinBridge).toEqual(bridge);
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

describe("Previous out of the instrumental", () => {
  it("forgets the hold point at once, so two quick presses still leave a bridge that knows its twin has not had its turn", () => {
    useStore.setState({ currentTrack: twin, history: [b, a], queue: [c] });
    useStore.getState().setTwinBridge({ ...bridge, morphStartSec: 55 });
    useStore.getState().previous();
    useStore.getState().previous();
    expect(useStore.getState().currentTrack?.id).toBe("b");
    expect(useStore.getState().twinBridge?.morphStartSec).toBeNull();
  });

  it("leaves the hold point alone when Previous leaves another song", () => {
    useStore.setState({ currentTrack: b, history: [twin], queue: [c] });
    useStore.getState().setTwinBridge({ ...bridge, morphStartSec: 55 });
    useStore.getState().previous();
    expect(useStore.getState().twinBridge?.morphStartSec).toBe(55);
  });
});

describe("a pair is judged afresh with a new queue", () => {
  it("forgets the judged pair when a list is played again", () => {
    useStore.getState().setTwinBridgeJudged("a>b");
    useStore.getState().playTrackList([a, b], 0);
    expect(useStore.getState().twinBridgeJudged).toBeNull();
  });
});

describe("a shuffle does not draw the bridge's instrumental again", () => {
  it("takes it off the unplayed list when it starts", () => {
    useStore.setState({ currentTrack: a, queue: [twin, b], shuffleSession: { pool: [a, b, c, twin], unplayedIds: ["twin", "c"] } });
    useStore.getState().setTwinBridge(bridge);
    useStore.getState().next();
    expect(useStore.getState().shuffleSession?.unplayedIds).not.toContain("twin");
    expect(useStore.getState().queue.map((t) => t.id)).not.toContain("twin");
  });
});
