// Pushes the (already applied and staged) patch to its own branch and opens a pull request. Never runs the changed code.
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { report } from "./app.mjs";
import { cleanSummary, refusal, stagedChange } from "./guard.mjs";

const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
const tmp = process.env.RUNNER_TEMP;

// Checked again here: this job is the one that can write to the repository.
const reason = refusal(stagedChange());
if (reason) {
  await report("failed", { note: `${reason} The bot isn't allowed to, so no pull request was opened.` });
  console.log(reason);
} else {
  const id = process.env.FEEDBACK_ID;
  const passed = process.env.CHECKS === "success";
  const branch = `feedback-bot/${id}-${process.env.GITHUB_RUN_ID}`;
  const summary = cleanSummary(await readFile(`${tmp}/fix/summary.txt`, "utf8"));
  await writeFile(
    `${tmp}/body.md`,
    `## What changed and why

${summary || "(The bot gave no summary.)"}

Written by the feedback bot for feedback \`${id}\` (see the feedback inbox).

## Review gate (required before merging)

- ${passed ? "Lint, typecheck, tests and build passed in the bot's run." : "**Lint, typecheck, tests or build failed in the bot's run**, so this is a draft."}
- [ ] Ran \`/code-review\` and addressed every finding
- [ ] Tried it in the app: the bot can't open the app, so nobody has seen this working yet

## Risk

The instructions came from user feedback. Read the change before merging: merging deploys it.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
`,
  );
  run("git", "config", "user.name", "github-actions[bot]");
  run("git", "config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com");
  run("git", "switch", "-c", branch);
  run("git", "commit", "-m", `Fix from feedback ${id}`, "-m", "Co-Authored-By: Claude <noreply@anthropic.com>");
  run("git", "push", "origin", branch);
  const url = run("gh", "pr", "create", "--base", "master", "--head", branch, "--title", `Feedback fix: ${id}`, "--body-file", `${tmp}/body.md`, ...(passed ? [] : ["--draft"]));
  await report("pr", { prUrl: url.split("\n").pop(), note: passed ? "Its checks passed." : "Its checks failed, so it is a draft." });
}
