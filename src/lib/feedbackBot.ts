// Server-only. The fix bot: hands one submission to a GitHub Actions workflow (.github/workflows/feedback-bot.yml), where Claude writes a fix and
// opens a pull request. It never merges or deploys. The repository, its runs and their logs are public, so GitHub is told the submission's id and
// nothing else; the workflow reads the text and screenshots back through /api/bot/feedback with a secret.
import { createHash, timingSafeEqual } from "node:crypto";
import { isMissingTable, isUniqueClash } from "@/lib/internShiftServer";
import { prisma } from "@/lib/prisma";

/** Runs an intern's feedback may start by itself in 24 hours. Each costs Claude API money; past this the owner can still press Fix this. */
export const AUTO_FIXES_PER_DAY = 10;
/** A run that has said nothing for this long has died and may be started again. */
const STALE_MS = 2 * 60 * 60 * 1000;
export const FIX_ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

export type FixStatus = "starting" | "running" | "pr" | "no-change" | "failed";
export type StartResult = "started" | "already" | "limit" | "not-set-up" | "failed";
type Env = Record<string, string | undefined>;

/** The bot's settings, or null when any is missing (then there is no bot). */
export function botConfig(env: Env = process.env): { repo: string; token: string } | null {
  const repo = env.FEEDBACK_BOT_REPO?.trim() ?? "";
  const token = env.FEEDBACK_BOT_GITHUB_TOKEN?.trim() ?? "";
  if (!token || !env.FEEDBACK_BOT_SECRET?.trim() || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  return { repo, token };
}

/** Whether a request carries the workflow's secret. With no secret set, nothing does. */
export function isBotRequest(request: Request, env: Env = process.env): boolean {
  const secret = env.FEEDBACK_BOT_SECRET?.trim();
  if (!secret) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`));
}

/** A pull request address in our own repository, or null: the inbox links to it, so nothing else is accepted. */
export function cleanPrUrl(url: unknown, repo: string): string | null {
  const prefix = `https://github.com/${repo}/pull/`;
  return typeof url === "string" && url.startsWith(prefix) && /^\d{1,9}$/.test(url.slice(prefix.length)) ? url : null;
}

async function dispatch({ repo, token }: { repo: string; token: string }, feedbackId: string): Promise<void> {
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/feedback-bot.yml/dispatches`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    body: JSON.stringify({ ref: "master", inputs: { feedback_id: feedbackId } }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
}

/** Whether the bot may be started again on a submission it has already been started on. */
export function canRetryFix(status: string, updatedAt: Date, now = new Date()): boolean {
  if (status === "failed" || status === "no-change") return true;
  return status !== "pr" && now.getTime() - updatedAt.getTime() > STALE_MS;
}

/** Starts the bot on one submission, once: a second call while it is working, or after it opened a pull request, changes nothing. */
export async function startFix(feedbackId: string, trigger: "auto" | "admin", now = new Date()): Promise<StartResult> {
  const config = botConfig();
  if (!config) return "not-set-up";
  try {
    if (trigger === "auto") {
      const today = await prisma.feedbackFix.count({ where: { trigger: "auto", startedAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) } } });
      if (today >= AUTO_FIXES_PER_DAY) return "limit";
    }
    try {
      await prisma.feedbackFix.create({ data: { feedbackId, trigger, status: "starting" } });
    } catch (err) {
      if (!isUniqueClash(err)) throw err;
      const { count } = await prisma.feedbackFix.updateMany({
        where: {
          feedbackId,
          OR: [{ status: { in: ["failed", "no-change"] } }, { status: { in: ["starting", "running"] }, updatedAt: { lt: new Date(now.getTime() - STALE_MS) } }],
        },
        data: { status: "starting", trigger, note: null, prUrl: null, startedAt: now },
      });
      if (count === 0) return "already";
    }
  } catch (err) {
    if (isMissingTable(err)) return "not-set-up";
    throw err;
  }
  try {
    await dispatch(config, feedbackId);
    return "started";
  } catch (err) {
    console.error("[feedback bot] could not start the workflow:", err instanceof Error ? err.message : err);
    await prisma.feedbackFix.update({ where: { feedbackId }, data: { status: "failed", note: "GitHub didn't start the bot. Check its token." } });
    return "failed";
  }
}
