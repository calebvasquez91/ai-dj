// What the bot may change. Its instructions come from feedback anyone could have written, so this check, not the prompt, is what holds it back.
//
// It works from what is allowed, never from what is dangerous:
//   - only the files on EDITABLE: the screens, components and styles people see. Everything else is refused, tests included.
//   - only code that runs in the browser, importing only what the browser is sent already (or a new file on the same list).
//   - no name that leads out of that, such as `process` or `eval`, beyond the uses a file already had.
// The code is read with TypeScript's own parser, so how a line is written makes no difference. What no reading can rule out is an ordinary-looking
// change that does harm, so a person still has to read every pull request. Tested in src/lib/feedbackBotGuard.test.ts.
import { execFileSync } from "node:child_process";
import { posix } from "node:path";
import ts from "typescript";

const MAX_FILES = 30;
/** The only files the bot may change or add. Pages have to exist already. */
const EDITABLE = [
  /^src\/components\/[A-Za-z0-9]+\.tsx$/,
  /^src\/ui\/[A-Za-z0-9]+\.tsx$/,
  /^src\/features\/que\/[A-Za-z0-9]+\.tsx$/,
];
const EDITABLE_EXISTING = [/^src\/app\/\(app\)\/((artist|inspiration|library|playlist|playlists|search|settings)\/)?page\.tsx$/, /^src\/(app\/globals|features\/que\/que)\.css$/];
/** Components on those paths that deal with accounts, the admin, feedback or data about people. */
const NOT_EDITABLE = /^src\/components\/[^/]*(Admin|Account|Auth|Feedback|Intern|Login|Password|Service|SignIn|SignUp|Stats|Telemetry)[^/]*$/i;

/** Names that reach the server's settings, or run text as code. Wherever one is used counts, whatever it is used for. */
const RISKY_NAMES = new Set(["process", "globalThis", "global", "eval", "Function", "constructor", "require", "module", "exports", "Reflect", "__proto__", "getBuiltinModule"]);
const RISKY_TAGS = new Set(["script", "iframe", "object", "embed", "base", "meta", "link"]);
const RISKY_ATTRIBUTES = new Set(["dangerouslySetInnerHTML", "srcDoc"]);

/** What one file imports when it runs (types are gone by then), the risky things in it, and whether it can be read at all. */
function parse(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const imports = [];
  const risks = [];
  const risk = (node) => risks.push(node.getText(file).replace(/\s+/g, " ").trim());
  /** The whole of what a risky name is part of, so a harmless use (process.env.NODE_ENV) never covers for another (process.env.AUTH_SECRET). */
  const riskyUse = (name) => {
    let node = name.parent;
    while (ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent) || ts.isCallExpression(node.parent)) node = node.parent;
    risk(node);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : node;
      const names = ts.isImportDeclaration(node) ? (clause?.name ? null : clause?.namedBindings) : clause.exportClause;
      const typesOnly = clause?.isTypeOnly || (names && (ts.isNamedImports(names) || ts.isNamedExports(names)) && names.elements.length > 0 && names.elements.every((e) => e.isTypeOnly));
      if (node.moduleSpecifier && !typesOnly) imports.push(node.moduleSpecifier.text);
      if (typesOnly) return;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      if (node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) imports.push(node.arguments[0].text);
      else risk(node);
    } else if (ts.isImportEqualsDeclaration(node) || ts.isMetaProperty(node) || ts.isModuleDeclaration(node)) risk(node);
    else if (ts.isIdentifier(node) && RISKY_NAMES.has(node.text)) riskyUse(node);
    else if (ts.isStringLiteralLike(node) && (RISKY_NAMES.has(node.text) || node.text === "use server" || /^\s*javascript:/i.test(node.text))) riskyUse(node);
    else if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && RISKY_TAGS.has(node.tagName.getText(file).toLowerCase())) risk(node);
    else if (ts.isJsxAttribute(node) && RISKY_ATTRIBUTES.has(node.name.getText(file))) risk(node);
    // A name put together from pieces: x["con" + "structor"].
    else if (ts.isElementAccessExpression(node) && (ts.isTemplateExpression(node.argumentExpression) || (ts.isBinaryExpression(node.argumentExpression) && /["'`]/.test(node.argumentExpression.getText(file))))) risk(node);
    // Calling whatever a computed name turns out to be: x[a + b](...).
    else if (ts.isCallExpression(node) && ts.isElementAccessExpression(node.expression) && !ts.isNumericLiteral(node.expression.argumentExpression)) risk(node.expression);
    ts.forEachChild(node, visit);
  };
  visit(file);
  const first = file.statements[0];
  return {
    imports,
    risks,
    client: first !== undefined && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use client",
    // Comments that make the compiler load something, and anything it can't make sense of.
    unreadable: file.parseDiagnostics.length > 0 || file.referencedFiles.length + file.typeReferenceDirectives.length + file.libReferenceDirectives.length + file.amdDependencies.length > 0 || /@jsx/i.test(text),
  };
}

const withoutEnding = (path) => path.replace(/(\.d)?\.[^./]+$/, "").replace(/\/index$/, "").toLowerCase();

/** Which file of `paths` an import means; null when it is none of them, or not under src. */
function resolve(paths, from, spec) {
  const base = spec.startsWith("@/") ? posix.normalize(`src/${spec.slice(2)}`) : posix.join(posix.dirname(from), spec);
  if (!base.startsWith("src/")) return null;
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((p) => paths.has(p)) ?? null;
}
const isLocal = (spec) => /^(@\/|\.)/.test(spec);

const known = new WeakMap();
/** Everything the browser is sent as the repository stands: each client file with all it imports, and the packages those use. */
function browserSide(tree) {
  if (known.has(tree)) return known.get(tree);
  const files = new Set();
  const packages = new Set();
  for (const [path, text] of tree) if (/^src\/.*\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path) && /use client/.test(text) && parse(path, text).client) files.add(path);
  for (const path of files) {
    if (!/\.tsx?$/.test(path)) continue;
    for (const spec of parse(path, tree.get(path)).imports) {
      const to = isLocal(spec) ? resolve(tree, path, spec) : null;
      if (to) files.add(to);
      else if (!isLocal(spec)) packages.add(spec);
    }
  }
  const result = { files, packages };
  known.set(tree, result);
  return result;
}

/** Whether `after` has anything `before` doesn't, counting repeats. */
function hasMore(after, before) {
  const left = [...before];
  return after.some((item) => {
    const at = left.indexOf(item);
    if (at === -1) return true;
    left.splice(at, 1);
    return false;
  });
}
/** Lines of a style sheet that make the build load something, and any escape that could spell one. */
const styleLoads = (text) => text.split(/[;\n]/).filter((part) => /@\s*(import|plugin|config|source|reference|tailwind)|\\[0-9a-f]/i.test(part)).map((part) => part.trim());

/**
 * `files`: [{ path, mode }] of everything the patch touches (mode as git prints it, "000000" for a deletion). `before` and `after`: Maps of every
 * path in the repository on each side to its text (empty for a file that isn't code). Returns why the patch is refused, or null.
 */
export function refusal({ files, before, after }) {
  if (files.length === 0) return "The patch is empty.";
  if (files.length > MAX_FILES) return `The patch touches more than ${MAX_FILES} files.`;
  const isNew = (path) => !before.has(path);
  for (const { path, mode } of files) {
    const listed = EDITABLE.some((rule) => rule.test(path)) || (!isNew(path) && EDITABLE_EXISTING.some((rule) => rule.test(path)));
    if (!listed || NOT_EDITABLE.test(path) || /\.test\./.test(path)) return "The patch changes something other than the screens, components and styles.";
    if (mode !== "100644" || !after.has(path)) return "The patch deletes a file, or adds a link or a program.";
    // A new file could be picked up in place of one with the same name and another ending.
    if (isNew(path) && [...after.keys()].some((other) => other !== path && withoutEnding(other) === withoutEnding(path))) return "The patch adds a file with the same name as another.";
  }
  const browser = browserSide(before);
  const added = new Set(files.map((f) => f.path).filter(isNew));
  for (const { path } of files) {
    const text = after.get(path);
    if (path.endsWith(".css")) {
      if (hasMore(styleLoads(text), styleLoads(before.get(path)))) return "The patch makes a style sheet load something.";
      continue;
    }
    const is = parse(path, text);
    const was = isNew(path) ? { risks: [], client: true } : parse(path, before.get(path));
    if (is.unreadable) return "The patch has code that can't be read.";
    if (!isNew(path) && !browser.files.has(path)) return "The patch changes something that runs on the server.";
    if (was.client && !is.client) return "The patch has code that isn't marked as the browser's.";
    if (hasMore(is.risks, was.risks)) return "The patch uses something the bot may not use.";
    for (const spec of is.imports) {
      const to = isLocal(spec) ? resolve(after, path, spec) : null;
      if (isLocal(spec) ? !to || !(browser.files.has(to) || added.has(to)) : !browser.packages.has(spec)) return "The patch imports something the browser isn't sent today.";
    }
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
