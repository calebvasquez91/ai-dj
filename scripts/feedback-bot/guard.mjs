// What the bot may change. Its instructions come from feedback anyone could have written, so this check, not the prompt, is what holds it back.
//
// It works from what is allowed, never from what is dangerous:
//   - only the files on EDITABLE: the screens, components and styles people see. Everything else is refused, tests included.
//   - only code that runs in the browser, importing only what the browser is sent already (or a new file on the same list).
//   - nothing that leads out of that, beyond the uses a file already had: names such as `process` or `eval`, raw HTML, and reading x[k] when the code
//     doesn't show what k is (that is how a hidden name would be reached).
//   - nothing that login, sign-up or only the admin's pages load.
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

/** Names that reach the server's settings, run text as code, or put raw HTML on the page. Wherever one is used counts, whatever it is used for. */
const RISKY_NAMES = new Set([
  "process", "globalThis", "global", "self", "eval", "Function", "constructor", "require", "module", "exports", "Reflect", "WebAssembly", "getBuiltinModule",
  "__proto__", "getPrototypeOf", "getOwnPropertyDescriptor", "getOwnPropertyDescriptors", "__lookupGetter__", "__lookupSetter__",
  "dangerouslySetInnerHTML", "srcDoc", "srcdoc", "innerHTML", "outerHTML", "insertAdjacentHTML", "setHTMLUnsafe", "parseHTMLUnsafe", "createContextualFragment", "DOMParser", "write", "writeln",
  "createElement", "createElementNS", "setAttribute", "setAttributeNS", "Worker", "SharedWorker", "serviceWorker", "importScripts",
]);
const TIMERS = new Set(["setTimeout", "setInterval", "setImmediate"]);
const RISKY_TAGS = new Set(["script", "iframe", "object", "embed", "base", "meta", "link"]);
const RISKY_TEXT = /^(use server|script|iframe|embed)$|^\s*javascript:/i;

/** What one file imports when it runs (types are gone by then), and whether it can be read at all. */
function parse(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const imports = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && !typesOnly(node)) imports.push(node.moduleSpecifier.text);
    } else if (isDynamicImport(node) && importedText(node) !== null) imports.push(importedText(node));
    ts.forEachChild(node, visit);
  };
  visit(file);
  const first = file.statements[0];
  return {
    file,
    imports,
    client: first !== undefined && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use client",
    // Comments that make the compiler load something, and anything it can't make sense of.
    unreadable: file.parseDiagnostics.length > 0 || file.referencedFiles.length + file.typeReferenceDirectives.length + file.libReferenceDirectives.length + file.amdDependencies.length > 0 || /@jsx/i.test(text),
  };
}
function typesOnly(node) {
  const clause = ts.isImportDeclaration(node) ? node.importClause : node;
  const names = ts.isImportDeclaration(node) ? (clause?.name ? null : clause?.namedBindings) : clause.exportClause;
  return Boolean(clause?.isTypeOnly || (names && (ts.isNamedImports(names) || ts.isNamedExports(names)) && names.elements.length > 0 && names.elements.every((e) => e.isTypeOnly)));
}
const isDynamicImport = (node) => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
const importedText = (node) => (node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]) ? node.arguments[0].text : null);
/** Types are gone when the code runs. (What a class extends looks like a type to the parser, but it does run.) */
const isType = (node) => (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);
const isFunction = (node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node);
/** The expression without brackets, `as X` and `!`. */
const bare = (node) => (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node) ? bare(node.expression) : node);

const K = ts.SyntaxKind;
const MATHS = new Set([K.MinusToken, K.AsteriskToken, K.AsteriskAsteriskToken, K.SlashToken, K.PercentToken, K.AmpersandToken, K.BarToken, K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken]);
/** Whether an expression can only ever be a number, going by how it is written. */
function isNumber(node) {
  const n = bare(node);
  if (ts.isNumericLiteral(n) || ts.isPostfixUnaryExpression(n)) return true;
  if (ts.isPrefixUnaryExpression(n)) return n.operator !== K.ExclamationToken;
  if (ts.isConditionalExpression(n)) return isNumber(n.whenTrue) && isNumber(n.whenFalse);
  return ts.isBinaryExpression(n) && (MATHS.has(n.operatorToken.kind) || (n.operatorToken.kind === K.PlusToken && isNumber(n.left) && isNumber(n.right)));
}
/** x["name"] and x[+i] say what they read. x[k] could be reading anything, `constructor` included. */
const isPlainKey = (node) => ts.isStringLiteralLike(bare(node)) || isNumber(node);

/** Whether a node is somewhere values are put into, as in ({ a: b } = c). */
function isAssignedTo(node) {
  for (let n = node; n.parent; n = n.parent) {
    const up = n.parent;
    if (ts.isBinaryExpression(up) && up.left === n && up.operatorToken.kind >= K.FirstAssignment && up.operatorToken.kind <= K.LastAssignment) return true;
    if ((ts.isForOfStatement(up) || ts.isForInStatement(up)) && up.initializer === n) return true;
    if (!(ts.isObjectLiteralExpression(up) || ts.isArrayLiteralExpression(up) || ts.isPropertyAssignment(up) || ts.isShorthandPropertyAssignment(up) || ts.isSpreadAssignment(up) || ts.isSpreadElement(up) || ts.isBinaryExpression(up) || ts.isParenthesizedExpression(up))) return false;
  }
  return false;
}

/** Everything risky in a file. Each comes with whatever in the file decides what it means, so one that was there can't be kept and given a new meaning. */
function risksIn(file) {
  const declared = new Map(); // name -> the places that give it a value
  const note = (name, node) => declared.set(name, [...(declared.get(name) ?? []), node]);
  const survey = (node) => {
    if (isType(node)) return;
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isImportClause(node) || ts.isImportSpecifier(node) || ts.isNamespaceImport(node) || ts.isEnumDeclaration(node)) && node.name && ts.isIdentifier(node.name)) note(node.name.text, node);
    else if (ts.isIdentifier(node) && isAssignedTo(node)) note(node.text, node.parent);
    ts.forEachChild(node, survey);
  };
  survey(file);

  const say = (node) => node.getText(file).replace(/\s+/g, " ").trim();
  /** A node's text, then that of whatever gives its names their values, and theirs. */
  const meaning = (node) => {
    const seen = new Set();
    const parts = [say(node)];
    const follow = (n) => {
      if (isType(n)) return;
      if (ts.isPropertyAccessExpression(n)) return follow(n.expression);
      if (ts.isPropertyAssignment(n) && !ts.isComputedPropertyName(n.name)) return follow(n.initializer);
      if (ts.isIdentifier(n) && !seen.has(n.text)) {
        seen.add(n.text);
        for (const from of declared.get(n.text) ?? []) {
          let whole = from;
          while (ts.isBindingElement(whole)) whole = whole.parent.parent;
          parts.push(say(from));
          if (whole !== from && whole.initializer) parts.push(say(whole.initializer));
          if (whole.initializer) follow(whole.initializer);
          else if (!ts.isParameter(whole)) ts.forEachChild(whole, follow);
          // What a callback is handed depends on what it is given to; what a loop yields, on what it loops over.
          else if (ts.isCallExpression(whole.parent.parent)) {
            parts.push(say(whole.parent.parent.expression));
            follow(whole.parent.parent.expression);
          }
          const loop = whole.parent?.parent;
          if (loop && (ts.isForOfStatement(loop) || ts.isForInStatement(loop))) {
            parts.push(say(loop.expression));
            follow(loop.expression);
          }
        }
        return;
      }
      ts.forEachChild(n, follow);
    };
    follow(node);
    return parts.join("\n");
  };

  const risks = [];
  const risk = (node) => risks.push(meaning(node));
  /** The whole of what a risky name is part of, so a harmless use (process.env.NODE_ENV) never covers for another (process.env.AUTH_SECRET). */
  const riskyUse = (name) => {
    let node = name.parent;
    while (ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent) || ts.isCallExpression(node.parent)) node = node.parent;
    risk(node);
  };
  const all = (name, test) => (declared.get(name) ?? []).length > 0 && declared.get(name).every(test);
  const isConst = (node) => ts.isVariableDeclaration(node) && node.initializer && ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const) !== 0;
  /** A name that is always a function made in this file, or the "done" of a new Promise. */
  const isFunctionName = (name) => all(name, (from) => {
    if (ts.isFunctionDeclaration(from)) return true;
    if (ts.isParameter(from)) return isFunction(from.parent) && ts.isNewExpression(from.parent.parent) && say(from.parent.parent.expression) === "Promise" && !declared.has("Promise");
    return isConst(from) && isFunction(bare(from.initializer));
  });
  const isSafeTimer = (name) => {
    let callee = name;
    if (ts.isPropertyAccessExpression(name.parent) && name.parent.name === name && say(name.parent.expression) === "window") callee = name.parent;
    const call = callee.parent;
    if (!ts.isCallExpression(call) || call.expression !== callee || call.arguments.length === 0) return false;
    const what = bare(call.arguments[0]);
    return isFunction(what) || (ts.isIdentifier(what) && isFunctionName(what.text));
  };
  /** A component made here or imported. A variable could hold "script". */
  const isComponentName = (name) => all(name, (from) => ts.isFunctionDeclaration(from) || ts.isClassDeclaration(from) || ts.isImportClause(from) || (ts.isImportSpecifier(from) && /^([A-Z]|default$)/.test((from.propertyName ?? from.name).text)) || (isConst(from) && isComponentValue(from.initializer)));
  /** What a component is made from: a function, or one wrapped by React or Next. */
  const isComponentValue = (value) => {
    const v = bare(value);
    return isFunction(v) || (ts.isCallExpression(v) && /^(React\.)?(memo|forwardRef|lazy|dynamic|createContext)$/.test(say(v.expression)));
  };
  /** Whether what a file calls by a component's name could turn out to be a piece of text, which the file importing it would use as a tag. */
  const couldBeText = (value) => {
    const v = bare(value);
    return !(isComponentValue(v) || isNumber(v) || ts.isStringLiteralLike(v) || ts.isObjectLiteralExpression(v) || ts.isArrayLiteralExpression(v) || ts.isNewExpression(v) || ts.isClassExpression(v));
  };

  const visit = (node) => {
    if (isType(node)) return;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && typesOnly(node)) return;
    if (isDynamicImport(node) && importedText(node) === null) risk(node);
    else if (ts.isImportEqualsDeclaration(node) || ts.isMetaProperty(node) || ts.isModuleDeclaration(node)) risk(node);
    else if (ts.isIdentifier(node) && RISKY_NAMES.has(node.text)) riskyUse(node);
    else if (ts.isIdentifier(node) && TIMERS.has(node.text) && !isSafeTimer(node)) riskyUse(node);
    else if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) && (RISKY_NAMES.has(node.text) || TIMERS.has(node.text) || RISKY_TEXT.test(node.text))) riskyUse(node);
    else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      if (RISKY_TAGS.has(say(tag))) risk(node);
      else if (ts.isIdentifier(tag) ? !/^[a-z]/.test(tag.text) && !isComponentName(tag.text) : !ts.isJsxNamespacedName(tag)) risk(tag);
    } else if (ts.isElementAccessExpression(node) && !isPlainKey(node.argumentExpression)) risk(node);
    // A component told which tag to be: <Text as={x}>.
    else if ((ts.isJsxAttribute(node) || ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && say(node.name) === "as" && !(node.initializer && ts.isStringLiteral(node.initializer))) risk(node);
    else if (ts.isVariableStatement(node) && node.parent === file) {
      for (const d of node.declarationList.declarations) if (ts.isIdentifier(d.name) ? /^[A-Z]/.test(d.name.text) && (!isConst(d) || couldBeText(d.initializer)) : true) risk(d);
    } else if (ts.isExportAssignment(node) && !(isComponentValue(node.expression) || (ts.isIdentifier(node.expression) && isComponentName(node.expression.text)))) risk(node);
    else if (ts.isExportSpecifier(node) && node.propertyName) risk(node);
    // The same by taking apart: const { [k]: x } = y, and ({ [k]: x } = y).
    else if (ts.isComputedPropertyName(node) && !isPlainKey(node.expression) && (ts.isBindingElement(node.parent) || isAssignedTo(node.parent))) risk(node.parent.parent);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return risks;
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

const reached = new WeakMap();
/** The components that deal with more than the app's ordinary screens: all that login, sign-up and the other pages outside (app) load, and what only the admin's pages load. */
function sensitive(tree) {
  if (reached.has(tree)) return reached.get(tree);
  const code = [...tree.keys()].filter((path) => /^src\/.*\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path));
  const links = new Map(code.map((path) => [path, parse(path, tree.get(path)).imports.map((spec) => (isLocal(spec) ? resolve(tree, path, spec) : null)).filter(Boolean)]));
  const from = (start) => {
    const all = new Set(start);
    for (const path of all) for (const to of links.get(path) ?? []) all.add(to);
    return all;
  };
  const pages = code.filter((path) => path.startsWith("src/app/"));
  const isAdmin = (path) => path.startsWith("src/app/(app)/admin/");
  const outside = from(pages.filter((path) => !path.startsWith("src/app/(app)/")));
  const ordinary = from(pages.filter((path) => !isAdmin(path)));
  const result = new Set([...outside, ...[...from(pages.filter(isAdmin))].filter((path) => !ordinary.has(path))]);
  reached.set(tree, result);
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
/** Lines of a style sheet that load something, in the build or in the browser, and any escape that could spell one. Only a picture in the sheet itself or on this site is fine. */
const styleLoads = (text) =>
  text
    .split(/[;\n]/)
    .filter((part) => /@\s*(import|plugin|config|source|reference|tailwind)|\\[0-9a-f]|\b(image|image-set|src)\s*\(|\burl\s*\((?!\s*["']?(data:|\/(?![/\\])))/i.test(part))
    .map((part) => part.trim());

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
    // Style sheets are left out: the check on what they load is what makes them safe on every page.
    if (path.endsWith(".tsx") && sensitive(before).has(path)) return "The patch changes something the login, sign-up or admin pages use.";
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
    const was = isNew(path) ? null : parse(path, before.get(path));
    if (is.unreadable) return "The patch has code that can't be read.";
    if (!isNew(path) && !browser.files.has(path)) return "The patch changes something that runs on the server.";
    if ((!was || was.client) && !is.client) return "The patch has code that isn't marked as the browser's.";
    if (hasMore(risksIn(is.file), was ? risksIn(was.file) : [])) return "The patch uses something the bot may not use.";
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
