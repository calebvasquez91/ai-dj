import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fix = vi.hoisted(() => ({ count: vi.fn(), create: vi.fn(), updateMany: vi.fn(), update: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { feedbackFix: fix } }));

import { AUTO_FIXES_PER_DAY, botConfig, canRetryFix, cleanPrUrl, isBotRequest, startFix } from "@/lib/feedbackBot";

const github = vi.fn();
beforeEach(() => {
  vi.stubEnv("FEEDBACK_BOT_REPO", "me/app");
  vi.stubEnv("FEEDBACK_BOT_GITHUB_TOKEN", "tok");
  vi.stubEnv("FEEDBACK_BOT_SECRET", "s3cret");
  vi.stubGlobal("fetch", github.mockReset().mockResolvedValue(new Response(null, { status: 204 })));
  fix.count.mockReset().mockResolvedValue(0);
  fix.create.mockReset().mockResolvedValue({});
  fix.updateMany.mockReset().mockResolvedValue({ count: 0 });
  fix.update.mockReset().mockResolvedValue({});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("startFix", () => {
  it("tells GitHub the id and nothing else (the runs are public)", async () => {
    expect(await startFix("f1", "auto")).toBe("started");
    expect(JSON.parse(github.mock.calls[0][1].body)).toEqual({ ref: "master", inputs: { feedback_id: "f1" } });
  });

  it("doesn't start twice on the same feedback", async () => {
    fix.create.mockRejectedValue(Object.assign(new Error(), { code: "P2002" }));
    expect(await startFix("f1", "admin")).toBe("already");
    expect(github).not.toHaveBeenCalled();
    fix.updateMany.mockResolvedValue({ count: 1 }); // it had failed: a second try is allowed
    expect(await startFix("f1", "admin")).toBe("started");
  });

  it("stops starting by itself at the daily limit, which doesn't hold the owner back", async () => {
    fix.count.mockResolvedValue(AUTO_FIXES_PER_DAY);
    expect(await startFix("f1", "auto")).toBe("limit");
    expect(await startFix("f1", "admin")).toBe("started");
  });

  it("does nothing until every setting is there, and records a refusal from GitHub", async () => {
    github.mockResolvedValue(new Response(null, { status: 403 }));
    expect(await startFix("f1", "admin")).toBe("failed");
    expect(fix.update.mock.calls[0][0].data.status).toBe("failed");
    vi.stubEnv("FEEDBACK_BOT_SECRET", "");
    expect(botConfig()).toBeNull();
    expect(await startFix("f2", "auto")).toBe("not-set-up");
  });
});

describe("what the workflow may do", () => {
  const request = (authorization?: string) => new Request("http://x", { headers: authorization ? { authorization } : {} });

  it("needs the secret, and with none set nobody has it", () => {
    expect(isBotRequest(request("Bearer s3cret"))).toBe(true);
    for (const bad of [undefined, "Bearer nope", "s3cret", "Bearer "]) expect(isBotRequest(request(bad))).toBe(false);
    vi.stubEnv("FEEDBACK_BOT_SECRET", "");
    expect(isBotRequest(request("Bearer "))).toBe(false);
  });

  it("can only point the owner at a pull request of ours", () => {
    expect(cleanPrUrl("https://github.com/me/app/pull/12", "me/app")).toBe("https://github.com/me/app/pull/12");
    for (const bad of ["https://github.com/me/app/pull/12/../../x", "https://github.com/evil/app/pull/1", "javascript:alert(1)", "https://github.com/me/app/pull/", 5]) {
      expect(cleanPrUrl(bad, "me/app")).toBeNull();
    }
  });

  it("allows another try after a failure or a run that went silent, not after a pull request", () => {
    const now = new Date();
    const old = new Date(now.getTime() - 3 * 60 * 60 * 1000);
    expect(canRetryFix("failed", now, now)).toBe(true);
    expect(canRetryFix("running", now, now)).toBe(false);
    expect(canRetryFix("running", old, now)).toBe(true);
    expect(canRetryFix("pr", old, now)).toBe(false);
  });
});
