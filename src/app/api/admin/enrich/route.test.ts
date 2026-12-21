import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: null as { id: string } | null,
  ready: true,
  createRun: vi.fn(),
  selectTrackIds: vi.fn(),
  load: vi.fn(),
  apply: vi.fn(),
}));
vi.mock("@/auth", () => ({ auth: vi.fn(async () => (mocks.user ? { user: mocks.user } : null)) }));
vi.mock("@/lib/enrich/prismaLibrary", () => ({ enrichTablesReady: vi.fn(async () => mocks.ready), prismaLibrary: { load: mocks.load, apply: mocks.apply } }));
vi.mock("@/lib/enrich/runStore", () => ({
  AUTO_SETTING: "autoEnrichNewUploads",
  createRun: mocks.createRun,
  selectTrackIds: mocks.selectTrackIds,
  dashboard: vi.fn(async () => ({ counts: {}, hitRates: [], runs: [] })),
  getSetting: vi.fn(async () => null),
  applyRun: vi.fn(),
  revertRun: vi.fn(),
  drain: vi.fn(async () => ({ processed: 0, retrying: 0, failed: 0, more: false })),
  setDecisionsBulk: vi.fn(),
  editProposal: vi.fn(),
  runDetail: vi.fn(),
  runSummary: vi.fn(),
  setSetting: vi.fn(),
}));

import { POST, GET } from "./route";
import { POST as applyPost } from "./[runId]/apply/route";
import { POST as revertPost } from "./[runId]/revert/route";
import { PATCH } from "./[runId]/route";
import { POST as drainPost, GET as drainGet } from "./run/route";

const post = (body: unknown) => POST(new Request("http://x/api/admin/enrich", { method: "POST", body: JSON.stringify(body) }));
const ctx = { params: Promise.resolve({ runId: "r1" }) };

beforeEach(() => {
  mocks.user = null;
  mocks.ready = true;
  process.env.ADMIN_USER_IDS = "admin-1";
  delete process.env.CRON_SECRET;
  mocks.createRun.mockReset().mockResolvedValue({ runId: "r1", queued: 2 });
  mocks.selectTrackIds.mockReset().mockResolvedValue(["a", "b"]);
});

describe("enrichment is admin only, decided by the server", () => {
  it("rejects a signed-out caller with 401 and a signed-in non-admin with 403, and starts nothing", async () => {
    expect((await post({ scope: "all" })).status).toBe(401);
    mocks.user = { id: "plain-user" };
    expect((await post({ scope: "all" })).status).toBe(403);
    expect((await GET()).status).toBe(403);
    expect((await applyPost(new Request("http://x", { method: "POST" }), ctx)).status).toBe(403);
    expect((await revertPost(new Request("http://x", { method: "POST" }), ctx)).status).toBe(403);
    expect((await PATCH(new Request("http://x", { method: "PATCH", body: "{}" }), ctx)).status).toBe(403);
    expect((await drainPost(new Request("http://x/api/admin/enrich/run", { method: "POST" }))).status).toBe(403);
    expect(mocks.createRun).not.toHaveBeenCalled();
    expect(mocks.selectTrackIds).not.toHaveBeenCalled();
  });

  it("an admin's run is a dry run unless they say otherwise", async () => {
    mocks.user = { id: "admin-1" };
    const res = await post({ scope: "missing-only" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ runId: "r1", dryRun: true });
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({ dryRun: true, createdBy: "admin-1", kind: "manual" });
    // a dry run touches the library nowhere
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("answers 503, not a crash, when the tables do not exist yet", async () => {
    mocks.user = { id: "admin-1" };
    mocks.ready = false;
    expect((await post({ scope: "all" })).status).toBe(503);
    expect(mocks.createRun).not.toHaveBeenCalled();
  });

  it("rejects a bad scope", async () => {
    mocks.user = { id: "admin-1" };
    expect((await post({ scope: "everything" })).status).toBe(400);
  });

  it("the scheduler's secret opens the drain, and only on the right value", async () => {
    process.env.CRON_SECRET = "s3cret";
    const good = new Request("http://x/api/admin/enrich/run", { headers: { authorization: "Bearer s3cret" } });
    expect((await drainGet(good)).status).toBe(200);
    expect((await drainGet(new Request("http://x", { headers: { authorization: "Bearer nope" } }))).status).toBe(401);
    expect((await drainGet(new Request("http://x"))).status).toBe(401);
  });
});
