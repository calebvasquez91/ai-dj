// What the bot may change. Its instructions come from feedback anyone could have written, so this list, not the prompt, is what keeps it out of
// sign-in, permissions, the build, the database and itself. Tested in src/lib/feedbackBotGuard.test.ts.

const MAX_FILES = 30;
const ALLOWED = /^(src|public)\//;
const OFF_LIMITS = [
  /^src\/(auth|middleware|proxy|instrumentation(-client)?)\.[^/]+$/,
  /^src\/app\/api\/(auth|admin|bot)\//,
  /^src\/app\/\(app\)\/admin\//,
  /^src\/lib\/(prisma|apiRoute|apiValidation|storage|rateLimit|uploadGuard|uploadLimit|mailer)\./,
  /^src\/lib\/feedback(Admin|Owner|Bot|ImagesServer)[^/]*$/,
];

/** `files`: [{ path, mode }] of everything the patch touches (mode as git prints it, "000000" for a deletion). Returns why it is refused, or null. */
export function refusal(files) {
  if (files.length === 0) return "The patch is empty.";
  if (files.length > MAX_FILES) return `The patch touches more than ${MAX_FILES} files.`;
  for (const { path, mode } of files) {
    if (!ALLOWED.test(path) || path.split("/").includes("..")) return "The patch changes files outside src and public.";
    if (OFF_LIMITS.some((rule) => rule.test(path))) return "The patch changes sign-in, admin, storage or the bot itself.";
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

/** Claude's summary made safe for a public page: no @mentions, no links or HTML, no email addresses, and not long. */
export function cleanSummary(text) {
  return String(text ?? "")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "(removed)")
    .replace(/https?:\/\/\S+/g, "(link removed)")
    .replace(/[<>@\[\]!#]/g, "")
    .trim()
    .slice(0, 2000);
}
