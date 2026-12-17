import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  owner: true,
  count: vi.fn(),
  findMany: vi.fn(),
  groupBy: vi.fn(),
}));
vi.mock("@/lib/feedbackOwner", () => ({ feedbackOwnerSession: vi.fn(async () => (mocks.owner ? { user: { id: "u-admin" } } : null)) }));
vi.mock("@/lib/prisma", () => ({ prisma: { fxSound: { count: mocks.count, findMany: mocks.findMany, groupBy: mocks.groupBy } } }));
vi.mock("@/lib/storage", () => ({ getStorageBackend: () => "blob" }));

import { GET } from "./route";

const get = (qs = "") => GET(new Request(`http://x/api/admin/fx?${qs}`));
const sound = (id: string) => ({
  id,
  name: `riser_${id}`,
  fileName: `riser_${id}.wav`,
  storageKey: `https://x.blob.vercel-storage.com/riser_${id}.wav`,
  mimeType: "audio/wav",
  category: "transition",
  durationSec: 8,
  bpm: null,
  key: null,
  tagsJson: '["Splice FX"]',
  playlistAffinityJson: "[]",
  createdAt: new Date("2026-12-09T20:06:00Z"),
  user: { email: "a@example.com" },
});

beforeEach(() => {
  mocks.owner = true;
  mocks.count.mockReset().mockResolvedValue(120);
  mocks.findMany.mockReset().mockResolvedValue([sound("1")]);
  mocks.groupBy.mockReset().mockResolvedValue([{ category: "loop", _count: { _all: 100 } }, { category: "effect", _count: { _all: 20 } }]);
});

describe("GET /api/admin/fx", () => {
  it("does not exist for anyone but the admin, and reads nothing", async () => {
    mocks.owner = false;
    expect((await get()).status).toBe(404);
    expect(mocks.count).not.toHaveBeenCalled();
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("returns one page of rows with the total, and the library-wide counts only when asked", async () => {
    mocks.count.mockResolvedValueOnce(120).mockResolvedValueOnce(30).mockResolvedValueOnce(7);
    const res = await get("q=riser&page=2&pageSize=25&sort=duration&dir=desc&category=transition&counts=1");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ total: 120, page: 2, pages: 5, pageSize: 25 });
    expect(body.rows[0]).toMatchObject({ id: "1", name: "riser_1", tags: ["Splice FX"], playlistAffinity: [], addedBy: "a@example.com", sourceUrl: "https://x.blob.vercel-storage.com/riser_1.wav" });
    expect(body.counts).toEqual({ total: 120, categories: { transition: 0, loop: 100, effect: 20, background: 0, vocal: 0 }, locked: expect.any(Number), untagged: expect.any(Number) });
    const args = mocks.findMany.mock.calls[0][0];
    expect(args).toMatchObject({ skip: 25, take: 25 });
    expect(JSON.stringify(args.where)).toContain("riser");
    expect(JSON.stringify(args.where)).toContain('"category":"transition"');
    expect(args.orderBy[0]).toEqual({ durationSec: "desc" });
  });

  it("runs only the search's own count on an ordinary request (the library-wide counts do not depend on it)", async () => {
    const body = await (await get("q=sel")).json();
    expect(body.counts).toBeNull();
    expect(mocks.count).toHaveBeenCalledTimes(1);
    expect(mocks.groupBy).not.toHaveBeenCalled();
  });

  it("shows the last page when the asked-for page is past the end", async () => {
    const body = await (await get("page=99&pageSize=50")).json();
    expect(body.page).toBe(3);
    expect(mocks.findMany.mock.calls[0][0].skip).toBe(100);
  });

  it("shows page 1 of 1 for an empty catalog", async () => {
    mocks.count.mockResolvedValue(0);
    mocks.findMany.mockResolvedValue([]);
    const body = await (await get()).json();
    expect(body).toMatchObject({ total: 0, page: 1, pages: 1, rows: [] });
  });
});
