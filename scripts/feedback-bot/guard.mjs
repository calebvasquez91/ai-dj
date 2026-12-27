// What the bot may change. Its instructions come from feedback anyone could have written, so this check, not the prompt, is what keeps it to the
// interface and pure logic, and out of the server: sign-in, permission checks, limits, the database, the build and itself.
//
// It goes by what the code is connected to, not by a list of names. The whole source tree is read before and after the change, and a change is
// refused when it touches a file the server uses (an API route or a server module imports it, however indirectly), or when a file it touches
// leads to server code, or imports anything that can't be followed. It reads text, not a parse tree, so where it can't be sure it says no.
// It is a fence, not a proof: a person still has to read the pull request. Tested in src/lib/feedbackBotGuard.test.ts.
import { execFileSync } from "node:child_process";
import { posix } from "node:path";

const MAX_FILES = 30;
const ALLOWED = /^(src\/.*\.(tsx?|css)|public\/.*)$/;
const OFF_LIMITS = [
  /(^|\/)\./, // dotfiles, and ".." with them
  /(^|\/)(CLAUDE|AGENTS)(\.local)?\.md$/i, // instructions the next Claude would follow
  /^public\/.*\.(m?js|html?|xml|wasm)$/i, // code served as it is, past lint and tests
  /^src\/[^/]+$/, // auth, proxy, instrumentation
  /^src\/pages\//, // Next.js's other router, API routes included
  /^src\/app\/(.*\/)?(route|layout|template)\.[jt]sx?$/, // every API route, and the layout that asks for a sign-in
  /^src\/app\/api\//,
  /^src\/app\/\(app\)\/admin\//,
  /^src\/lib\/(admin|api|upload|storage|rateLimit|mailer|prisma|feedback(Admin|Owner|Bot))[^/]*$/,
];
const isTest = (path) => /\.test\.tsx?$/.test(path);
const isCode = (path) => /^src\/.*\.tsx?$/.test(path);

/** What marks a file as server code whatever it is called: a package or built-in only a server has, a server action, or a setting the browser never gets. */
const SERVER_CODE = [
  /["'`](next\/(server|headers|cache)|next-auth|@prisma\/[^"'`]*|@vercel\/blob|pg|server-only)["'`]/,
  /["'`]node:/,
  /["'`]use server["'`]/,
  /\bprocess\s*\.\s*env\b(?!\.(NEXT_PUBLIC_|NODE_ENV\b))/,
];
const SERVER_PATH = /^src\/(app\/api\/|pages\/api\/|(auth|proxy|middleware|instrumentation)\.ts$)/;
const isServer = (path, text) => SERVER_PATH.test(path) || SERVER_CODE.some((rule) => rule.test(text));

/** Ways to load or reach something without naming it in an import that can be read. */
const UNREADABLE = [
  /\bimport\s*\((?!\s*(["'])[^"'\\\n]*\1\s*\))/, // import() of anything but one plain string
  /\bimport\s*\.\s*meta\b(?!\.url\b)/,
  /\brequire\s*(\(|\.|\[|\?\.)|[=(,:]\s*require\s*[;,)]/,
  /\b(eval|Function)\s*\(/,
  /\b(globalThis|global)\s*(\?\.\s*)?\[/,
  /\.\s*process\b/,
  /\bprocess\s*(\?\.|\[|\.(?!\s*env\.(NEXT_PUBLIC_|NODE_ENV\b)))|[=(,:]\s*process\s*[;,)}]/,
];

const GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|//.*\n)*`;
const IMPORT = new RegExp(String.raw`\b(?:from|import|require)\b${GAP}\(?${GAP}(["'\`])([^"'\`\n]*)\1`, "g");
/** An import that is gone once compiled. Only the plain one-statement form counts, so nothing real can hide behind it. */
const TYPE_IMPORT = /^(?:import|export) type (?:\{[\w\s,$]*\}|\* as \w+|\w+) from "[^"\\\n]*";?[ \t]*$/gm;
const importsOf = (text) => [...text.replace(TYPE_IMPORT, "").matchAll(IMPORT)].map((m) => m[2]);
const isLocal = (spec) => /^(@\/|\.)/.test(spec);

const read = new WeakMap();
/** `tree`: Map of every path in the repository to its text (empty for a file that isn't code). Worked out once for each Map. */
function readTree(tree) {
  if (!read.has(tree)) read.set(tree, workOut(tree));
  return read.get(tree);
}

function workOut(tree) {
  const find = (from, spec) => {
    const base = spec.startsWith("@/") ? posix.normalize(`src/${spec.slice(2)}`) : posix.join(posix.dirname(from), spec);
    if (base.startsWith("src/generated/")) return base; // the database client: made at build time, so not in the repository
    return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((p) => tree.has(p)) ?? null;
  };
  const links = new Map();
  for (const [path, text] of tree) {
    if (isCode(path) && !isTest(path)) links.set(path, importsOf(text).filter(isLocal).map((spec) => find(path, spec)));
  }
  const server = (path) => path.startsWith("src/generated/") || isServer(path, tree.get(path) ?? "");
  const reach = (starts) => {
    const seen = new Set(starts);
    for (const path of seen) for (const to of links.get(path) ?? []) if (to) seen.add(to);
    return seen;
  };
  // Pages and layouts only draw: the rules they rely on are in modules that are server code themselves.
  const usedByServer = reach([...links.keys()].filter((path) => path.endsWith(".ts") && server(path)));
  // Server code that is in the browser's bundle already (the AI modules' shared types and checks): reaching it gives nothing away.
  const inBrowser = reach([...links.keys()].filter((path) => /^\s*["']use client["']/.test(tree.get(path))));
  // The packages the interface uses; any other is new to it, or the server's.
  const interfaceFiles = [...links.keys()].filter((path) => ![...reach([path])].some((to) => server(to) && !inBrowser.has(to)));
  const packages = new Set(interfaceFiles.flatMap((path) => importsOf(tree.get(path)).filter((spec) => !isLocal(spec))));
  return { links, server, reach, usedByServer, inBrowser, packages };
}

/**
 * `files`: [{ path, mode }] of everything the patch touches (mode as git prints it, "000000" for a deletion). `before` and `after`: the whole
 * repository on each side, as `readTree` takes it. Returns why the patch is refused, or null.
 */
export function refusal({ files, before, after }) {
  if (files.length === 0) return "The patch is empty.";
  if (files.length > MAX_FILES) return `The patch touches more than ${MAX_FILES} files.`;
  for (const { path, mode } of files) {
    if (!ALLOWED.test(path)) return "The patch changes something other than the app's own code, styles and pictures.";
    if (OFF_LIMITS.some((rule) => rule.test(path))) return "The patch changes sign-in, permissions, an API, storage or the bot itself.";
    if (mode !== "100644" && mode !== "000000") return "The patch adds a link or a program.";
  }
  const was = readTree(before);
  const is = readTree(after);
  const leadsToServer = (tree, path) => [...tree.reach([path])].some((to) => tree.server(to) && !was.inBrowser.has(to));
  for (const { path } of files) {
    const text = after.get(path) ?? "";
    if (path.endsWith(".css") && /@(plugin|config)\b|@import\s+(?!"tailwindcss";)/.test(text)) return "The patch makes a style sheet load something.";
    if (!isCode(path) || isTest(path)) continue; // a test never runs in the app, and nothing in the app may import one
    if (was.server(path) || is.server(path) || leadsToServer(was, path)) return "The patch changes server code.";
    if (was.usedByServer.has(path) || is.usedByServer.has(path)) return "The patch changes something the server relies on.";
    if (UNREADABLE.some((rule) => rule.test(text))) return "The patch loads code in a way that can't be checked.";
    const had = new Set(importsOf(before.get(path) ?? ""));
    for (const spec of importsOf(text)) {
      if (!isLocal(spec) && !was.packages.has(spec) && !had.has(spec)) return "The patch uses a package the interface doesn't use yet.";
    }
    const links = is.links.get(path) ?? [];
    if (links.some((to) => to === null || isTest(to))) return "The patch imports something that can't be followed.";
    const linked = new Set(was.links.get(path));
    if (links.some((to) => is.server(to) && !linked.has(to)) || leadsToServer(is, path)) return "The patch makes the interface reach into server code.";
  }
  return null;
}

/** Reads `git diff --cached --raw -z --no-renames`. */
export function parseRaw(raw) {
  const parts = raw.split("\0");
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) files.push({ mode: parts[i].split(" ")[1], path: parts[i + 1] });
  return files;
}

/** The staged change as `refusal` wants it. `gitArgs`: where the repository is, when it isn't the current folder's own. */
export function stagedChange(gitArgs = []) {
  const git = (args, input) => execFileSync("git", [...gitArgs, ...args], { input, maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "ignore"] });
  /** `list` lines are "<mode> ... <sha>[ stage]\t<path>"; only the code's text is read. */
  const tree = (list) => {
    const entries = list.toString("utf8").split("\0").filter(Boolean).map((line) => ({ sha: line.slice(0, line.indexOf("\t")).match(/\b[0-9a-f]{40,64}\b/)[0], path: line.slice(line.indexOf("\t") + 1) }));
    const all = new Map(entries.map((e) => [e.path, ""]));
    const code = entries.filter((e) => /^src\/.*\.(tsx?|css)$/.test(e.path));
    if (code.length === 0) return all;
    const out = git(["cat-file", "--batch"], code.map((e) => `${e.sha}\n`).join(""));
    let at = 0;
    for (const e of code) {
      const end = out.indexOf(10, at);
      const [, type, size] = out.toString("utf8", at, end).split(" ");
      if (type !== "blob") throw new Error("Could not read the source tree.");
      all.set(e.path, out.toString("utf8", end + 1, end + 1 + Number(size)));
      at = end + 1 + Number(size) + 1;
    }
    return all;
  };
  return {
    files: parseRaw(git(["diff", "--cached", "--raw", "-z", "--no-renames"]).toString("utf8")),
    before: tree(git(["ls-tree", "-r", "-z", "HEAD"])),
    after: tree(git(["ls-files", "-s", "-z"])),
  };
}

/** Claude's summary made safe for a public page: no @mentions, no links or HTML, no email addresses, and not long. */
export function cleanSummary(text) {
  return String(text ?? "")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "(removed)")
    .replace(/https?:\/\/\S+/g, "(link removed)")
    .replace(/[<>@\[\]!#]/g, "")
    .trim()
    .slice(0, 2000);
}
