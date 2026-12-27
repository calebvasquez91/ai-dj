import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beatCredit, parseBeat } from "@/lib/internShift";

/** The server's side of one open shift, crediting beats by the real rule. */
const shift = { lastBeatAt: new Date(), totalsJson: null as string | null, activeSec: 0 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-27T12:00:00Z"));
  Object.assign(shift, { lastBeatAt: new Date(), totalsJson: null, activeSec: 0 });
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) });
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("fetch", async (url: string, init: { method: string; body?: string }) => {
    const body = init.body ? JSON.parse(init.body) : {};
    if (init.method === "PATCH") {
      const { credit, totals } = beatCredit(shift, new Date(), parseBeat(body));
      Object.assign(shift, { lastBeatAt: new Date(), totalsJson: JSON.stringify(totals), activeSec: shift.activeSec + credit });
    }
    const name = body.name ?? new URL(url, "http://localhost").searchParams.get("name");
    return Response.json({ isIntern: true, onClock: [], shift: name ? { id: "s1", name, startedAt: "", activeSec: shift.activeSec, reported: false } : null });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useInternClock", () => {
  it("goes on counting at once for someone who left their shift by mistake and rejoined it", async () => {
    const { useInternClock } = await import("./internClock");
    const clock = useInternClock.getState();
    const minutes = async (n: number) => {
      for (let i = 0; i < n * 2; i++) {
        vi.advanceTimersByTime(30_000);
        await clock.beat();
      }
    };
    await clock.clockIn("Mika");
    await minutes(10);
    expect(shift.activeSec).toBe(600);
    clock.leave();
    await vi.advanceTimersByTimeAsync(0);
    expect(useInternClock.getState().shift).toBeNull();
    await clock.clockIn("Mika", true);
    await minutes(5);
    expect(shift.activeSec).toBe(900);
  });
});
