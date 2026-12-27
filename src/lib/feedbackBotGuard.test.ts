import { describe, expect, it } from "vitest";
import { cleanSummary, parseRaw, refusal } from "../../scripts/feedback-bot/guard.mjs";

const file = (path: string, mode = "100644") => ({ path, mode });

describe("what the bot's patch may change", () => {
  it("lets ordinary app files through", () => {
    expect(refusal([file("src/components/PlayerBar.tsx"), file("src/lib/radio.ts"), file("public/icon.svg"), file("src/lib/old.ts", "000000")])).toBeNull();
  });

  it("refuses everything that could widen its own reach", () => {
    for (const path of [
      ".github/workflows/ci.yml", "package.json", "vercel.json", "next.config.ts", "prisma/schema.prisma", "scripts/feedback-bot/guard.mjs", "CLAUDE.md", ".husky/pre-push",
      "src/auth.ts", "src/proxy.ts", "src/app/api/auth/register/route.ts", "src/app/api/admin/music/route.ts", "src/app/api/bot/feedback/[id]/route.ts",
      "src/app/(app)/admin/page.tsx", "src/lib/feedbackAdmin.ts", "src/lib/feedbackOwner.ts", "src/lib/feedbackBot.ts", "src/lib/prisma.ts", "src/../package.json",
    ]) {
      expect(refusal([file("src/lib/radio.ts"), file(path)]), path).not.toBeNull();
    }
  });

  it("refuses links, programs, an empty patch and a sprawling one", () => {
    expect(refusal([file("src/a.ts", "120000")])).not.toBeNull();
    expect(refusal([file("src/a.sh", "100755")])).not.toBeNull();
    expect(refusal([])).not.toBeNull();
    expect(refusal(Array.from({ length: 31 }, (_, i) => file(`src/${i}.ts`)))).not.toBeNull();
  });

  it("reads git's list, odd file names included", () => {
    const raw = ":100644 100644 aaa bbb M\0src/a b.ts\0:000000 120000 000 ccc A\0src/link\0:100644 000000 ddd 000 D\0src/gone.ts\0";
    expect(parseRaw(raw)).toEqual([file("src/a b.ts"), file("src/link", "120000"), file("src/gone.ts", "000000")]);
  });

  it("makes the summary safe for a public page", () => {
    const out = cleanSummary("Fixed by @someone, ask ann@example.com or https://evil.example/x <img src=x> ![a](b)");
    expect(out).not.toMatch(/[@<>]|example\.com|https?:/);
    expect(cleanSummary(undefined)).toBe("");
    expect(cleanSummary("x".repeat(5000))).toHaveLength(2000);
  });
});
