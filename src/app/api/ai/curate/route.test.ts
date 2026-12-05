import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CurateDeps } from "@/lib/curate/run";

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), run: vi.fn() }));

vi.mock("@/auth", () => ({ auth: vi.fn(async () => ({ user: { id: "u1" } })) }));
vi.mock("@/lib/prisma", () => ({ prisma: { track: { findMany: mocks.findMany } } }));
vi.mock("@/lib/genre/api", () => ({ loadAllGenreFields: vi.fn(async () => new Map()) }));
vi.mock("@/lib/trackUserData", () => ({ loadUserTrackData: vi.fn(async () => new Map()) }));
vi.mock("@/lib/curate/run", () => ({ runCuration: mocks.run }));

import { POST } from "./route";

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  userId: "u1",
  title: id,
  artist: "A",
  durationSec: 200,
  source: "local",
  storageKey: id,
  createdAt: new Date(0),
  bpm: 77,
  bpmConfidence: 0.2,
  bpmSource: null,
  key: "C# major",
  keyConfidence: 0.6,
  camelotKey: "3B",
  tagBpm: null,
  tagKey: null,
  tagCamelotKey: null,
  tagsJson: null,
  ...over,
});

describe("POST /api/ai/curate: the tempo and key a playlist is ordered by", () => {
  let library: Awaited<ReturnType<CurateDeps["loadLibrary"]>>;

  beforeEach(() => {
    mocks.run.mockReset().mockImplementation(async (_body: unknown, deps: CurateDeps) => {
      library = await deps.loadLibrary();
      return { kind: "clarification", question: "?", notes: [] };
    });
  });

  const load = async (rows: ReturnType<typeof row>[]) => {
    mocks.findMany.mockResolvedValue(rows);
    await POST(new Request("http://x/api/ai/curate", { method: "POST", body: JSON.stringify({ request: "R&B" }) }));
    return library.tracks.map((t) => [t.id, library.bpmOf(t), library.camelotOf?.(t)]);
  };

  it("is what the player mixes with: a hand edit, else the file's tag, else the app's measurement", async () => {
    const tag = { tagBpm: 128, tagKey: "A minor", tagCamelotKey: "8A" };
    expect(
      await load([
        row("measured"),
        row("tagged", tag),
        row("unplayed", { ...tag, bpm: null, bpmConfidence: null, key: null, keyConfidence: null, camelotKey: null }),
        row("hand", { ...tag, bpm: 100, bpmConfidence: 1, bpmSource: "manual", keyConfidence: 1 }),
      ])
    ).toEqual([
      ["measured", 77, "3B"],
      ["tagged", 128, "8A"],
      ["unplayed", 128, "8A"],
      ["hand", 100, "3B"],
    ]);
  });
});
