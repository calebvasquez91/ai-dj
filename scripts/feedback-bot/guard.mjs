// What the bot may change. Its instructions come from feedback anyone could have written, so this list, not the prompt, is what keeps it to the
// interface and pure logic, and out of the server: sign-in, permission checks, the database, the build and itself. A file is judged by where it is
// and by what it holds, before and after, so a new server file is covered without being added here. Tested in src/lib/feedbackBotGuard.test.ts.
import { execFileSync } from "node:child_process";

const MAX_FILES = 30;
const ALLOWED = /^(src|public)\//;
const OFF_LIMITS = [
  /(^|\/)\./, // dotfiles, and ".." with them
  /(^|\/)(CLAUDE|AGENTS)(\.local)?\.md$/i, // instructions the next Claude would follow
  /^public\/.*\.(m?js|html?|xml|wasm)$/i, // code served as it is, past lint and tests
  /^src\/[^/]+$/, // auth, proxy, instrumentation
  /^src\/app\/(.*\/)?(route|layout|template)\.[jt]sx?$/, // every API route, and the layout that asks for a sign-in
  /^src\/app\/api\//,
  /^src\/app\/\(app\)\/admin\//,
  /^src\/lib\/(admin|api|upload|storage|rateLimit|mailer|prisma|feedback(Admin|Owner|Bot))[^/]*$/,
];
/** What marks a file as server code: the database, the session, the admin check, requests, files, or a setting the browser never gets. */
const SERVER_CODE = [
  /["']@\/(auth|generated\/[^"']*|lib\/(prisma|feedbackAdmin|feedbackOwner|storage|mailer))["']/,
  /["'](next\/(server|headers)|next-auth|@prisma\/[^"']*|@vercel\/blob|pg)["']/,
  /["']node:/,
  /["']use server["']/,
  /process\.env(?!\.(NEXT_PUBLIC_|NODE_ENV\b))/,
];

/**
 * `files`: [{ path, mode, before, after }] of everything the patch touches (mode as git prints it, "000000" for a deletion; before and after are
 * the file's text, empty when there is none). Returns why it is refused, or null.
 */
export function refusal(files) {
  if (files.length === 0) return "The patch is empty.";
  if (files.length > MAX_FILES) return `The patch touches more than ${MAX_FILES} files.`;
  for (const { path, mode, before = "", after = "" } of files) {
    if (!ALLOWED.test(path)) return "The patch changes files outside src and public.";
    if (OFF_LIMITS.some((rule) => rule.test(path))) return "The patch changes sign-in, permissions, an API, storage or the bot itself.";
    // A test never runs on the server, so it may name server modules (to mock them).
    if (!/\.test\.tsx?$/.test(path) && SERVER_CODE.some((rule) => rule.test(before) || rule.test(after))) return "The patch changes server code.";
    if (mode !== "100644" && mode !== "000000") return "The patch adds a link or a program.";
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
export function stagedFiles(gitArgs = []) {
  const git = (...args) => execFileSync("git", [...gitArgs, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  const text = (spec) => {
    try {
      return git("show", spec);
    } catch {
      return ""; // not there on this side: added or deleted
    }
  };
  return parseRaw(git("diff", "--cached", "--raw", "-z", "--no-renames")).map((f) => ({ ...f, before: text(`HEAD:${f.path}`), after: text(`:${f.path}`) }));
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
