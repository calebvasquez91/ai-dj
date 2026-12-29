// Puts the feedback and its screenshots in .feedback-bot/ for Claude to read. The folder is deleted before the patch is made.
import { mkdir, writeFile } from "node:fs/promises";
import { callApp, report } from "./app.mjs";

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

const feedback = await (await callApp()).json();
await mkdir(".feedback-bot", { recursive: true });
const screenshots = [];
for (const [i, type] of feedback.images.entries()) {
  if (!EXT[type]) continue;
  const name = `screenshot-${i + 1}.${EXT[type]}`;
  await writeFile(`.feedback-bot/${name}`, Buffer.from(await (await callApp(`/images/${i}`)).arrayBuffer()));
  screenshots.push(name);
}
await writeFile(".feedback-bot/feedback.json", JSON.stringify({ ...feedback, images: undefined, screenshots }, null, 2));
await report("running");
console.log("Feedback read.");
