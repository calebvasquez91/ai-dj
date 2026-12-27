import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cleanSummary, parseRaw, refusal, stagedChange } from "../../scripts/feedback-bot/guard.mjs";

/** A small app: a page and a component, logic the browser gets, a database module, a permission rule, a script, and sign-in. */
const APP: Record<string, string> = {
  "src/app/(app)/library/page.tsx": '"use client";\nimport Link from "next/link";\nimport { Card } from "@/components/Card";',
  "src/app/(app)/about/page.tsx": 'import Link from "next/link";',
  "src/app/login/page.tsx": '"use client";\nimport { signIn } from "next-auth/react";',
  "src/components/Card.tsx": '"use client";\nimport { useState } from "react";\nimport { shape } from "../lib/shape";\nimport type { Row } from "@/lib/rows";\nimport { Plain } from "@/ui/Plain";\nconst on = process.env.NODE_ENV;',
  "src/components/AccountMenu.tsx": '"use client";',
  "src/components/Stage.tsx": 'import { rows } from "@/lib/rows";',
  "src/ui/Plain.tsx": "export const Plain = () => null;",
  "src/app/globals.css": '@import "tailwindcss";',
  "src/lib/shape.ts": "export const shape = 1;",
  "src/lib/access.ts": "export const canEdit = (owner: string, user: string) => owner === user;",
  "src/lib/access.test.ts": "",
  "src/lib/prisma.ts": 'import { PrismaClient } from "@/generated/prisma/client";',
  "src/lib/rows.ts": 'import { prisma } from "@/lib/prisma";',
  "src/app/api/thing/route.ts": 'import { canEdit } from "@/lib/access";',
  "scripts/import.ts": "",
};
/** Judges a change to the small app: each path's new text, or null to delete it. */
const judge = (changes: Record<string, string | null>, mode = "100644") => {
  const after = new Map(Object.entries(APP));
  for (const [path, text] of Object.entries(changes)) if (text === null) after.delete(path);
    else after.set(path, text);
  return refusal({ files: Object.entries(changes).map(([path, text]) => ({ path, mode: text === null ? "000000" : mode })), before: new Map(Object.entries(APP)), after });
};
const PAGE = "src/app/(app)/library/page.tsx";
const CARD = "src/components/Card.tsx";

describe("what the bot's patch may change", () => {
  it("lets ordinary changes to screens, components and styles through", () => {
    expect(judge({ [PAGE]: `${APP[PAGE]}\nimport { New } from "@/components/New";`, "src/components/New.tsx": '"use client";\nimport { shape } from "@/lib/shape";\nexport const New = () => <b title="process">{shape}</b>;' })).not.toBeNull(); // a risky word, even as text
    expect(judge({ [PAGE]: `${APP[PAGE]}\nimport { New } from "@/components/New";`, "src/components/New.tsx": '"use client";\nimport { shape } from "@/lib/shape";\nexport const New = () => <b>in the process {shape}</b>;' })).toBeNull();
    expect(judge({ [CARD]: `${APP[CARD]}\n// from "nowhere", in the process\nconst a = [1]; a[0];`, "src/ui/Plain.tsx": "export const Plain = () => <i />;", "src/app/globals.css": `${APP["src/app/globals.css"]}\n.a { color: red }` })).toBeNull();
    expect(judge({ [CARD]: APP[CARD].replace("import { useState }", "import { useEffect, type FC }") })).toBeNull();
  });

  it("refuses every file that isn't on its list", () => {
    for (const path of [
      ".github/workflows/ci.yml", "package.json", "next.config.ts", "prisma/schema.prisma", "scripts/feedback-bot/guard.mjs", "CLAUDE.md", ".husky/pre-push", "public/icon.svg", "public/sw.js",
      "src/auth.ts", "src/proxy.ts", "src/app/layout.tsx", "src/app/(app)/layout.tsx", "src/app/api/thing/route.ts", "src/app/(app)/route.ts", "src/pages/api/x.ts", "src/app/(app)/admin/page.tsx",
      "src/app/login/page.tsx", "src/app/signup/page.tsx", "src/app/(app)/about/page.tsx", "src/app/(app)/new/page.tsx", "src/lib/shape.ts", "src/lib/access.ts",
      "src/components/AccountMenu.tsx", "src/components/AdminThing.tsx", "src/components/FeedbackDialog.tsx", "src/components/InternClock.tsx", "src/components/LoginForm.tsx",
      "src/components/deep/X.tsx", "src/components/x.ts", "src/components/X.jsx", "src/components/../lib/access.tsx", "src/components/CLAUDE.md", "src/components/Card.test.tsx", "src/lib/access.test.ts", "src/other.css",
    ]) {
      expect(judge({ [path]: '"use client";' }), path).toMatch(/other than the screens/);
    }
    expect(judge({ "src/components/Stage.tsx": "" })).toMatch(/server/);
  });

  it("refuses deleting, links, programs, an empty patch and a sprawling one", () => {
    expect(judge({ [CARD]: null })).not.toBeNull();
    expect(judge({ [CARD]: APP[CARD] }, "120000")).not.toBeNull();
    expect(judge({ [CARD]: APP[CARD] }, "100755")).not.toBeNull();
    expect(judge({})).not.toBeNull();
    expect(judge(Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`src/components/C${i}.tsx`, '"use client";'])))).not.toBeNull();
  });

  it("refuses a new file that could stand in for one with the same name", () => {
    for (const path of ["src/components/card.tsx", "src/ui/plain.tsx"]) expect(judge({ [path]: '"use client";' }), path).toMatch(/same name/);
    const tree = new Map([...Object.entries(APP), ["src/components/useThing.ts", ""], ["src/ui/index.ts", ""], ["src/components/group/index.ts", ""]]);
    for (const path of ["src/components/useThing.tsx", "src/ui/index.tsx", "src/components/group.tsx"]) {
      expect(refusal({ files: [{ path, mode: "100644" }], before: tree, after: new Map([...tree, [path, '"use client";']]) }), path).toMatch(/same name/);
    }
  });

  it("refuses importing anything the browser isn't sent already, however it is written", () => {
    for (const line of [
      'import { prisma } from "@/lib/prisma";',
      'import { prisma } from "../../../lib/prisma";',
      'import { prisma } from "@/lib/../lib/prisma.ts";',
      'import { prisma } from "@/lib/\\\nprisma";',
      'import { prisma } from //\u2028"@/lib/prisma";',
      'import { prisma } from //\r"@/lib/prisma";',
      'import{prisma}from/* */"@/lib/prisma"',
      'import { prisma } from "@/lib/\\x70risma";',
      '// import type {\nimport { prisma } from "@/lib/prisma";',
      'import { type Row, rows } from "@/lib/rows";',
      'import rows, { type Row } from "@/lib/rows";',
      'import "@/lib/prisma";',
      "export * from '@/lib/rows';",
      'export { rows } from "@/lib/rows";',
      'import { canEdit } from "@/lib/access";',
      'import p = require("@/lib/prisma");',
      'const p = await import("@/lib/prisma");',
      'const p = await import("@/lib" + "/prisma");',
      "const p = await import(`@/lib/${name}`);",
      'const p = require("@/lib/prisma");',
      'import { PrismaClient } from "@/generated/prisma/client";',
      'import x from "../../../../scripts/import";',
      'import x from "@/../scripts/import";',
      'import x from "@/lib/access.test";',
      'import x from "@/lib/nowhere";',
      'import fs from "fs";',
      'import fs from "node:fs";',
      'import { NextResponse } from "next/server";',
      'import x from "some-new-package";',
      'import x from "https://example.com/x.js";',
      '/** @jsxImportSource evil */',
      '/// <reference path="../../../lib/prisma.ts" />',
    ]) {
      expect(judge({ [PAGE]: line.startsWith("/") && !line.startsWith("// ") ? `${line}\n${APP[PAGE]}` : `${APP[PAGE]}\n${line}` }), JSON.stringify(line)).not.toBeNull();
    }
    expect(judge({ [PAGE]: `${APP[PAGE]}\nimport { New } from "@/components/New";`, "src/components/New.tsx": '"use client";\nexport * from "@/lib/rows";' })).toMatch(/imports/);
    expect(judge({ [PAGE]: `${APP[PAGE]}\nimport type { Row } from "@/lib/rows";\nimport { type Row as R } from "@/lib/rows";` })).toBeNull(); // gone once compiled
  });

  it("refuses the server's settings, running text as code, and raw HTML", () => {
    for (const line of [
      "const k = process.env.AUTH_SECRET;",
      "const { process: p } = globalThis as any;",
      "const { process } = window as any;",
      "const { ['process']: p } = window as any;",
      'const p = window["process"];',
      'const p = window["pro" + "cess"];',
      "const p = window[`pro${x}`];",
      "const p = \\u0070rocess;",
      "const e = eval;",
      'const f = (0, eval)("1");',
      'const f = new Function("return 1");',
      'const f = [].at.constructor("return 1");',
      'const f = [].at["constructor"]("return 1");',
      'window[name]("x");',
      "const u = import.meta.url;",
      'async function f() { "use server"; }',
      "const a = <div dangerouslySetInnerHTML={{ __html: x }} />;",
      '<script src="x" />;',
      '<iframe src="x"></iframe>;',
      '<a href="javascript:x()">x</a>;',
      "const broken = (;",
    ]) {
      expect(judge({ [PAGE]: `${APP[PAGE]}\n${line}` }), line).not.toBeNull();
    }
    expect(judge({ [CARD]: APP[CARD].replace("NODE_ENV", "AUTH_SECRET") })).not.toBeNull(); // a use it had doesn't cover another
    expect(judge({ [CARD]: APP[CARD].replace('"use client";', "") })).toMatch(/browser's/);
    expect(judge({ "src/components/New.tsx": "export const New = async () => null;" })).toMatch(/browser's/);
  });

  it("refuses a style sheet that makes the build load something", () => {
    for (const line of ['@plugin "./evil";', '@config "./evil";', '@import "./x.css";', '@import"https://example.com/x.css";', '@IMPORT url(x);', '@\\70lugin "./evil";', '@source "../../.env";']) {
      expect(judge({ "src/app/globals.css": `${APP["src/app/globals.css"]}\n${line}` }), line).toMatch(/style sheet/);
    }
  });

  it("holds for this repository", { timeout: 60_000 }, () => {
    const all = (readdirSync("src", { recursive: true }) as string[]).map((f) => `src/${f.replace(/\\/g, "/")}`).filter((f) => /\.(tsx?|css)$/.test(f) && !/generated\//.test(f));
    const tree = new Map(all.map((path) => [path, readFileSync(path, "utf8")]));
    const through = all.filter((path) => refusal({ files: [{ path, mode: "100644" }], before: tree, after: tree }) === null);
    for (const path of ["src/components/PlayerBar.tsx", "src/components/TopBar.tsx", "src/app/(app)/library/page.tsx", "src/ui/Button.tsx", "src/app/globals.css"]) expect(through).toContain(path);
    expect(through.filter((path) => /\/(lib|api|admin|login|signup)\/|layout|Account|Admin|Feedback|Intern/.test(path))).toEqual([]);
    // No server module counts as something the browser is sent already.
    const page = "src/components/PlayerBar.tsx";
    for (const server of all.filter((path) => /^src\/lib\/.*\.ts$/.test(path) && !/\.test\./.test(path) && /"@\/lib\/prisma"|"node:|"@\/auth"|"next\/server"|"@vercel\/blob"/.test(tree.get(path)!.replace(/^import type .*$/gm, "")))) {
      const after = new Map(tree).set(page, `${tree.get(page)}\nimport * as x from "@/${server.slice(4, -3)}";`);
      expect(refusal({ files: [{ path: page, mode: "100644" }], before: tree, after }), server).not.toBeNull();
    }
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
