// The bot's side of /api/bot/feedback (src/app/api/bot/feedback). Its log is public: errors carry a status code and never a body.
const id = process.env.FEEDBACK_ID ?? "";
const base = (process.env.APP_URL ?? "").replace(/\/+$/, "");

export async function callApp(path = "", init = {}) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("That isn't a feedback id.");
  if (!base.startsWith("https://")) throw new Error("Set the repository variable FEEDBACK_APP_URL to the app's https address.");
  const res = await fetch(`${base}/api/bot/feedback/${id}${path}`, {
    ...init,
    redirect: "error",
    headers: { ...init.headers, authorization: `Bearer ${process.env.FEEDBACK_BOT_SECRET ?? ""}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`The app answered ${res.status}.`);
  return res;
}

export const report = (status, more = {}) =>
  callApp("", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status, ...more }) });
