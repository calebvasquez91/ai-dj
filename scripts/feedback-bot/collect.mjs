// After Claude has finished: notes whether there is a patch, and what Claude said it did. With no change, that goes to the app only.
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { report } from "./app.mjs";
import { cleanSummary } from "./guard.mjs";

const tmp = process.env.RUNNER_TEMP;
const patch = await readFile(`${tmp}/fix.patch`, "utf8");
const result = JSON.parse(await readFile(`${tmp}/result.json`, "utf8"));
const summary = cleanSummary(result.result);

// The patch and summary are about to become public.
for (const secret of [process.env.ANTHROPIC_API_KEY, process.env.FEEDBACK_BOT_SECRET]) {
  if (secret && (patch.includes(secret) || summary.includes(secret))) throw new Error("A secret is in the output: stopping.");
}
if (result.is_error) throw new Error("Claude stopped before finishing.");

const changed = patch.trim() !== "";
if (changed) await writeFile(`${tmp}/summary.txt`, summary);
else await report("no-change", { note: summary });
await appendFile(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
console.log(changed ? "There is a fix." : "Nothing to change.");
