import { NextResponse } from "next/server";
import { apiHandler, jsonError } from "@/lib/apiRoute";
import { FIX_ID_SHAPE, cleanPrUrl, isBotRequest, type FixStatus } from "@/lib/feedbackBot";
import { readImagesJson } from "@/lib/feedbackImages";
import { describeUserAgent } from "@/lib/feedbackInbox";
import { singleLine } from "@/lib/feedback";
import { prisma } from "@/lib/prisma";

const REPORTS: readonly FixStatus[] = ["running", "pr", "no-change", "failed"];
type Params = { params: Promise<{ id: string }> };

/**
 * GET /api/bot/feedback/:id: what the fix bot needs to know about a submission it was started on. Only with the workflow's secret, only while that
 * submission is being worked on, and never who sent it: what the bot writes ends up in a public repository.
 */
async function handleGET(request: Request, { params }: Params) {
  if (!isBotRequest(request)) return jsonError(404, "Not found.");
  const { id } = await params;
  const fix = FIX_ID_SHAPE.test(id) ? await prisma.feedbackFix.findUnique({ where: { feedbackId: id }, include: { feedback: { include: { detail: true } } } }) : null;
  if (!fix || (fix.status !== "starting" && fix.status !== "running")) return jsonError(404, "Not found.");
  const { rating, comment, page, appVersion, userAgent, detail } = fix.feedback;
  return NextResponse.json({
    rating,
    comment,
    page,
    appVersion,
    browser: describeUserAgent(userAgent),
    finding: detail?.finding ?? null,
    images: readImagesJson(detail?.imagesJson).map((i) => i.type),
  });
}

/** POST { status, prUrl?, note? }: how the bot is getting on, shown in the owner's inbox. */
async function handlePOST(request: Request, { params }: Params) {
  if (!isBotRequest(request)) return jsonError(404, "Not found.");
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as { status?: unknown; prUrl?: unknown; note?: unknown } | null;
  const status = REPORTS.find((s) => s === body?.status);
  if (!FIX_ID_SHAPE.test(id) || !status) return jsonError(400, "That isn't a report.");
  const prUrl = cleanPrUrl(body?.prUrl, process.env.FEEDBACK_BOT_REPO?.trim() ?? "");
  if (status === "pr" && !prUrl) return jsonError(400, "That isn't a pull request of ours.");
  const note = typeof body?.note === "string" ? singleLine(body.note, 500) || null : null;
  const { count } = await prisma.feedbackFix.updateMany({ where: { feedbackId: id, status: { in: ["starting", "running"] } }, data: { status, prUrl, note } });
  if (count === 0) return jsonError(404, "Not found.");
  return NextResponse.json({ ok: true });
}

export const GET = apiHandler(handleGET);
export const POST = apiHandler(handlePOST);
