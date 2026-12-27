import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ clockIn: vi.fn(), loadClock: vi.fn() }));
vi.mock("@/auth", () => ({ auth: async () => ({ user: { id: "u1" } }) }));
vi.mock("@/lib/internShiftServer", () => ({ isInternAccount: async () => true, clockIn: mocks.clockIn, loadClock: mocks.loadClock }));

import { GET, PATCH, POST } from "./route";

const send = (method: string, body: unknown) => new Request("http://localhost/api/intern/clock", { method, body: JSON.stringify(body) });

beforeEach(() => {
  mocks.clockIn.mockReset().mockResolvedValue(true);
  mocks.loadClock.mockReset().mockResolvedValue({ isIntern: true, shift: null, onClock: [] });
});

describe("the intern clock on a shared account", () => {
  it("asks before joining a shift someone has open under that name", async () => {
    mocks.clockIn.mockResolvedValue(false);
    const refused = await POST(send("POST", { name: "Jannah" }));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ taken: true });
    expect((await POST(send("POST", { name: "Jannah", join: true }))).status).toBe(200);
  });

  it("goes by the name each device sends, and only by names on the list", async () => {
    await GET(new Request("http://localhost/api/intern/clock?name=Mika"));
    expect(mocks.loadClock).toHaveBeenLastCalledWith("u1", "Mika");
    await GET(new Request("http://localhost/api/intern/clock?name=Nobody"));
    expect(mocks.loadClock).toHaveBeenLastCalledWith("u1", null);
    await PATCH(send("PATCH", { name: "Jordan", source: "abcdefgh", total: 5 }));
    expect(mocks.loadClock).toHaveBeenLastCalledWith("u1", "Jordan", { beat: { source: "abcdefgh", total: 5 } });
    expect((await POST(send("POST", { name: "Nobody" }))).status).toBe(400);
  });
});
