import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cleanSummary, parseRaw, refusal, stagedChange } from "../../scripts/feedback-bot/guard.mjs";

/** A small app: a page, a client component, pure logic of its own, and an API route with a limit it relies on. */
const APP: Record<string, string> = {
  "src/app/(app)/about/page.tsx": 'import Link from "next/link";\nimport { Card } from "@/components/Card";',
  "src/components/Card.tsx": '"use client";\nimport { useState } from "react";\nimport { shape } from "../lib/shape";\nimport type { Row } from "@/lib/rows";',
  "src/components/old.ts": "",
  "src/app/theme.css": '@import "tailwindcss";',
  "src/lib/shape.ts": "export const shape = 1;",
  "src/lib/prisma.ts": 'import { PrismaClient } from "@/generated/prisma/client";',
  "src/lib/rows.ts": 'import { prisma } from "@/lib/prisma";',
  "src/lib/limits/index.ts": 'import { base } from "./base";',
  "src/lib/limits/base.ts": "export const base = 3;",
  "src/app/api/thing/route.ts": 'import { limits } from "@/lib/limits";',
};
/** Judges a change to the small app: each path's new text, or null to delete it. */
const judge = (changes: Record<string, string | null>, mode = "100644") => {
  const after = new Map(Object.entries(APP));
  for (const [path, text] of Object.entries(changes)) if (text === null) after.delete(path);
    else after.set(path, text);
  return refusal({ files: Object.entries(changes).map(([path, text]) => ({ path, mode: text === null ? "000000" : mode })), before: new Map(Object.entries(APP)), after });
};
const PAGE = "src/app/(app)/about/page.tsx";
const CARD = "src/components/Card.tsx";

describe("what the bot's patch may change", () => {
  it("lets ordinary interface changes through: edits, new files, deletions, tests, styles and pictures", () => {
    expect(judge({ [PAGE]: 'import { Card } from "@/components/Card";\nimport { New } from "@/components/New";', "src/components/New.tsx": 'import { shape } from "@/lib/shape";' })).toBeNull();
    expect(judge({ [CARD]: APP[CARD] + "\nconst b = process.env.NEXT_PUBLIC_STORAGE_BACKEND;" })).toBeNull();
    expect(judge({ "src/lib/shape.ts": "export const shape = 2;", "src/lib/shape.test.ts": 'vi.mock("@/lib/prisma");', "src/components/old.ts": null, "src/app/theme.css": APP["src/app/theme.css"] + " a {}", "public/icon.svg": "" })).toBeNull();
  });

  it("refuses everything that could widen its own reach", () => {
    for (const path of [
      ".github/workflows/ci.yml", "package.json", "vercel.json", "next.config.ts", "prisma/schema.prisma", "scripts/feedback-bot/guard.mjs", "CLAUDE.md", ".husky/pre-push",
      "src/auth.ts", "src/proxy.ts", "src/app/api/auth/register/route.ts", "src/app/api/admin/music/route.ts", "src/app/api/bot/feedback/[id]/route.ts", "src/pages/api/x.ts",
      "src/app/(app)/admin/page.tsx", "src/lib/feedbackAdmin.ts", "src/lib/feedbackOwner.ts", "src/lib/feedbackBot.ts", "src/lib/prisma.ts", "src/../package.json",
      "src/app/(app)/layout.tsx", "src/app/api/tracks/[id]/route.ts", "src/app/api/intern/clock/route.ts", "src/app/share/route.ts", "src/lib/uploadGuard.ts", "src/lib/adminAudit.ts",
      "src/CLAUDE.md", "src/lib/agents.md", "src/.env", "src/lib/x.mjs", "src/lib/x.wasm", "public/evil.html", "public/worklet.js",
    ]) {
      expect(judge({ "src/lib/shape.ts": "", [path]: "" }), path).not.toBeNull();
    }
  });

  it("refuses a file the server relies on, however indirectly, and one that is server code itself", () => {
    expect(judge({ "src/lib/limits/base.ts": "export const base = 9999;" })).toMatch(/relies on/);
    expect(judge({ "src/lib/limits/index.ts": null })).toMatch(/relies on/);
    expect(judge({ "src/lib/rows.ts": "" })).toMatch(/server code/); // taking the server part out is a change to it too
  });

  it("refuses a way into server code, whatever the import looks like", () => {
    for (const line of [
      'import { prisma } from "@/lib/prisma";',
      'import { prisma } from "../../../lib/prisma";',
      'import { prisma } from "@/lib/../lib/prisma.ts";',
      'import { PrismaClient } from "../../../generated/prisma/client";',
      'import{prisma}from/* */"@/lib/prisma"',
      'import {\n  prisma,\n} from // here\n  "@/lib/prisma";',
      "export * from '@/lib/rows';",
      '// import type {\nimport { prisma } from "@/lib/prisma";',
      'import type, { prisma } from "@/lib/prisma";',
      'const p = await import("@/lib/prisma");',
      'const p = await import("@/lib" + "/prisma");',
      "const p = await import(`@/lib/${name}`);",
      'const p = await import("@/lib/\\x70risma");',
      'const p = require("@/lib/prisma");',
      'import fs from "fs";',
      "import fs from 'node:fs';",
      'import { NextResponse } from "next/server";',
      'import x from "some-new-package";',
      'import { q } from "@/lib/nowhere";',
      '"use server";',
      "const k = process.env.AUTH_SECRET;",
      "const all = { ...process.env };",
      'const e = process["env"];',
      "const { env } = process;",
      "const e = globalThis.process;",
      'const e = globalThis["pro" + "cess"];',
      'const f = new Function("return 1");',
    ]) {
      expect(judge({ [PAGE]: `${APP[PAGE]}\n${line}` }), line).not.toBeNull();
    }
  });

  it("refuses the same through a file in between, or code kept in a test file", () => {
    expect(judge({ [PAGE]: 'import { x } from "@/lib/new";', "src/lib/new.ts": 'export * from "./rows";' })).not.toBeNull();
    expect(judge({ [PAGE]: 'import { x } from "@/lib/new.test";', "src/lib/new.test.ts": 'export * from "./rows";' })).toMatch(/followed/);
    expect(judge({ "src/app/theme.css": '@import "tailwindcss";\n@plugin "./evil";' })).toMatch(/style sheet/);
  });

  it("holds for this repository: nothing that reaches the database or a limit gets through, and the player does", { timeout: 60_000 }, () => {
    const all = (readdirSync("src", { recursive: true }) as string[]).map((f) => `src/${f.replace(/\\/g, "/")}`).filter((f) => /\.(tsx?|css)$/.test(f) && !/generated\//.test(f));
    const tree = new Map(all.map((path) => [path, readFileSync(path, "utf8")]));
    const through = all.filter((path) => !/\.test\./.test(path) && refusal({ files: [{ path, mode: "100644" }], before: tree, after: tree }) === null);
    // Type-only imports are gone once compiled.
    const direct = through.filter((path) => /^import (?!type ).*"@\/(lib\/prisma|auth)"|feedbackOwnerSession/m.test(tree.get(path)!));
    expect(direct).toEqual([]);
    for (const path of ["src/lib/userRateLimit.ts", "src/lib/stemBudget.ts", "src/lib/feedbackImages.ts", "src/lib/internShift.ts", "src/lib/playStatsServer.ts", "src/lib/genre/statsServer.ts", "src/lib/uploadLimit.ts"]) expect(through).not.toContain(path);
    for (const path of ["src/components/PlayerBar.tsx", "src/components/FeedbackDialog.tsx", "src/lib/store.ts", "src/lib/shuffle.ts"]) expect(through).toContain(path);
    expect(through.length).toBeGreaterThan(200);
  });

  it("reads a real staged change, with the repository kept elsewhere as in the workflow", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bot-guard-"));
    try {
      const work = path.join(dir, "work");
      mkdirSync(path.join(work, "src"), { recursive: true });
      const gitArgs = [`--git-dir=${dir}/repo.git`, `--work-tree=${work}`];
      const git = (...args: string[]) => execFileSync("git", [...gitArgs, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { cwd: work, stdio: "ignore" });
      git("init");
      writeFileSync(path.join(work, "src/a.ts"), "old é");
      git("add", "-A");
      git("commit", "-m", "x", "--no-verify");
      writeFileSync(path.join(work, "src/a.ts"), "new");
      writeFileSync(path.join(work, "src/b.ts"), "added");
      git("add", "-A");
      const { files, before, after } = stagedChange(gitArgs);
      expect(files).toEqual([
        { path: "src/a.ts", mode: "100644" },
        { path: "src/b.ts", mode: "100644" },
      ]);
      expect([...before]).toEqual([["src/a.ts", "old é"]]);
      expect([...after]).toEqual([["src/a.ts", "new"], ["src/b.ts", "added"]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses links, programs, an empty patch and a sprawling one", () => {
    expect(judge({ "src/lib/shape.ts": "x" }, "120000")).not.toBeNull();
    expect(judge({ "src/lib/shape.ts": "x" }, "100755")).not.toBeNull();
    expect(judge({})).not.toBeNull();
    expect(judge(Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`src/lib/${i}.ts`, ""])))).not.toBeNull();
  });

  it("reads git's list, odd file names included", () => {
    const raw = ":100644 100644 aaa bbb M\0src/a b.ts\0:000000 120000 000 ccc A\0src/link\0:100644 000000 ddd 000 D\0src/gone.ts\0";
    expect(parseRaw(raw)).toEqual([{ path: "src/a b.ts", mode: "100644" }, { path: "src/link", mode: "120000" }, { path: "src/gone.ts", mode: "000000" }]);
  });

  it("makes the summary safe for a public page", () => {
    const out = cleanSummary("Fixed by @someone, ask ann@example.com or https://evil.example/x <img src=x> ![a](b)");
    expect(out).not.toMatch(/[@<>]|example\.com|https?:/);
    expect(cleanSummary(undefined)).toBe("");
    expect(cleanSummary("x".repeat(5000))).toHaveLength(2000);
  });
});
