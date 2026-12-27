// After Claude has finished: stages what it changed, refuses what it may not change, and notes what it said it did. Run from the copy made before
// Claude started (see the workflow), with the repository's own .git kept out of Claude's reach: nothing Claude wrote is ever run here.
import { execFileSync } from "node:child_process";
import { appendFile, readFile, rm, writeFile } from "node:fs/promises";
import { report } from "./app.mjs";
import { cleanSummary, refusal, stagedChange } from "./guard.mjs";

const tmp = process.env.RUNNER_TEMP;
const gitArgs = [`--git-dir=${tmp}/repo.git`, "--work-tree=."];

const result = JSON.parse(await readFile(`${tmp}/result.json`, "utf8"));
if (result.is_error) throw new Error("Claude stopped before finishing.");
const summary = cleanSummary(result.result);

await rm(".feedback-bot", { recursive: true, force: true });
execFileSync("git", [...gitArgs, "add", "-A"], { stdio: "ignore" });
const patch = execFileSync("git", [...gitArgs, "diff", "--cached", "--binary"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// With no usable change, what happened goes to the app only: an uploaded file here is public.
let changed = false;
const reason = patch === "" ? null : refusal(stagedChange(gitArgs));
if (patch === "") {
  await report("no-change", { note: summary });
} else if (reason) {
  await report("failed", { note: `${reason} The bot isn't allowed to, so no pull request was opened.` });
} else {
  for (const secret of [process.env.ANTHROPIC_API_KEY, process.env.FEEDBACK_BOT_SECRET]) {
    if (secret && (patch.includes(secret) || summary.includes(secret))) throw new Error("A secret is in the output: stopping.");
  }
  await writeFile(`${tmp}/fix.patch`, patch);
  await writeFile(`${tmp}/summary.txt`, summary);
  changed = true;
}
await appendFile(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
console.log(changed ? "There is a fix." : (reason ?? "Nothing to change."));
