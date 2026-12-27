import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cleanSummary, parseRaw, refusal, stagedFiles } from "../../scripts/feedback-bot/guard.mjs";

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
      "src/app/(app)/layout.tsx", "src/app/api/tracks/[id]/route.ts", "src/app/api/intern/clock/route.ts", "src/app/share/route.ts", "src/lib/uploadGuard.ts", "src/lib/adminAudit.ts",
      "src/CLAUDE.md", "src/lib/agents.md", "src/.env", "public/evil.html", "public/worklet.js",
    ]) {
      expect(refusal([file("src/lib/radio.ts"), file(path)]), path).not.toBeNull();
    }
  });

  it("refuses server code wherever it is, by what the file holds before or after", () => {
    const changed = (before: string, after: string, path = "src/lib/thing.ts") => refusal([{ ...file(path), before, after }]);
    expect(changed('import { prisma } from "@/lib/prisma";', "")).not.toBeNull(); // taking the server part out is a change to it too
    for (const line of ['import { auth } from "@/auth";', 'import { NextResponse } from "next/server";', "import fs from 'node:fs';", '"use server";', "const k = process.env.AUTH_SECRET;", "const all = { ...process.env };"]) {
      expect(changed("", line), line).not.toBeNull();
    }
    expect(changed("", 'import { useSession } from "next-auth/react"; const b = process.env.NEXT_PUBLIC_STORAGE_BACKEND;')).toBeNull();
    expect(changed("", 'vi.mock("@/lib/prisma");', "src/lib/thing.test.ts")).toBeNull();
  });

  it("holds for this repository: no file that reaches the database or the session gets through, and the player does", () => {
    const all = (readdirSync("src", { recursive: true }) as string[]).map((f) => `src/${f.replace(/\\/g, "/")}`).filter((f) => /\.tsx?$/.test(f) && !/\.test\.|generated\//.test(f));
    const through = all.filter((path) => refusal([{ ...file(path), before: readFileSync(path, "utf8"), after: "" }]) === null);
    expect(through.filter((path) => /@\/lib\/prisma"|@\/auth"|feedbackOwnerSession/.test(readFileSync(path, "utf8")))).toEqual([]);
    expect(through).toContain("src/components/PlayerBar.tsx");
    expect(through).toContain("src/components/FeedbackDialog.tsx");
  });

  it("reads a real staged change, with the repository kept elsewhere as in the workflow", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bot-guard-"));
    try {
      const work = path.join(dir, "work");
      mkdirSync(path.join(work, "src"), { recursive: true });
      const gitArgs = [`--git-dir=${dir}/repo.git`, `--work-tree=${work}`];
      const git = (...args: string[]) => execFileSync("git", [...gitArgs, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { cwd: work, stdio: "ignore" });
      git("init");
      writeFileSync(path.join(work, "src/a.ts"), "old");
      git("add", "-A");
      git("commit", "-m", "x", "--no-verify");
      writeFileSync(path.join(work, "src/a.ts"), "new");
      writeFileSync(path.join(work, "src/b.ts"), "added");
      git("add", "-A");
      expect(stagedFiles(gitArgs)).toEqual([
        { path: "src/a.ts", mode: "100644", before: "old", after: "new" },
        { path: "src/b.ts", mode: "100644", before: "", after: "added" },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses links, programs, an empty patch and a sprawling one", () => {
    expect(refusal([file("src/lib/a.ts", "120000")])).not.toBeNull();
    expect(refusal([file("src/lib/a.sh", "100755")])).not.toBeNull();
    expect(refusal([])).not.toBeNull();
    expect(refusal(Array.from({ length: 31 }, (_, i) => file(`src/lib/${i}.ts`)))).not.toBeNull();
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
