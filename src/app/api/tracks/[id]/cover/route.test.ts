import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: null as { id: string } | null,
  track: null as { id: string; userId: string; title: string; artist: string } | null,
  setManualCover: vi.fn(),
  apply: vi.fn(),
}));
vi.mock("@/auth", () => ({ auth: vi.fn(async () => (mocks.user ? { user: mocks.user } : null)) }));
vi.mock("@/lib/prisma", () => ({ prisma: { track: { findUnique: vi.fn(async () => mocks.track) } } }));
vi.mock("@/lib/enrich/server", () => ({ setManualCover: mocks.setManualCover }));
vi.mock("@/lib/enrich/prismaLibrary", () => ({ prismaLibrary: { apply: mocks.apply } }));
vi.mock("@/lib/telemetryServer", () => ({ recordAuditEvent: vi.fn(), requestDeviceId: () => null }));

import { PUT, DELETE } from "./route";

const ctx = { params: Promise.resolve({ id: "t1" }) };
function put() {
  const body = new FormData();
  body.append("file", new File([new Uint8Array([1, 2, 3])], "c.jpg", { type: "image/jpeg" }));
  return PUT(new Request("http://x", { method: "PUT", body }), ctx);
}

beforeEach(() => {
  mocks.user = null;
  mocks.track = { id: "t1", userId: "owner-1", title: "Song", artist: "Artist" };
  process.env.ADMIN_USER_IDS = "admin-1";
  mocks.setManualCover.mockReset().mockResolvedValue({ source: "manual", hash: "a".repeat(64), url600: "", url120: "", releaseMbid: null });
  mocks.apply.mockReset().mockResolvedValue(undefined);
});

describe("changing or removing a song's cover", () => {
  it("needs a sign-in", async () => {
    expect((await put()).status).toBe(401);
    expect((await DELETE(new Request("http://x", { method: "DELETE" }), ctx)).status).toBe(401);
  });
  it("is refused for someone who neither added the song nor is the admin, and nothing is written", async () => {
    mocks.user = { id: "stranger" };
    expect((await put()).status).toBe(403);
    expect((await DELETE(new Request("http://x", { method: "DELETE" }), ctx)).status).toBe(403);
    expect(mocks.setManualCover).not.toHaveBeenCalled();
    expect(mocks.apply).not.toHaveBeenCalled();
  });
  it("lets the account that added the song, and the admin, change it", async () => {
    for (const id of ["owner-1", "admin-1"]) {
      mocks.user = { id };
      const res = await put();
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ coverSource: "manual" });
    }
  });
  it("removing records source none, so the job never puts one back", async () => {
    mocks.user = { id: "admin-1" };
    const res = await DELETE(new Request("http://x", { method: "DELETE" }), ctx);
    expect(res.status).toBe(204);
    expect(mocks.apply).toHaveBeenCalledWith("t1", { cover: expect.objectContaining({ source: "none" }) });
  });
  it("404s for a song that does not exist", async () => {
    mocks.user = { id: "admin-1" };
    mocks.track = null;
    expect((await put()).status).toBe(404);
  });
});
