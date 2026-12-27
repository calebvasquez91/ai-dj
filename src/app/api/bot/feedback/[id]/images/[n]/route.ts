import { apiHandler, jsonError } from "@/lib/apiRoute";
import { isBotRequest } from "@/lib/feedbackBot";
import { feedbackImageResponse } from "@/lib/feedbackImagesServer";
import { prisma } from "@/lib/prisma";

/** GET: one screenshot of a submission the fix bot is working on. Only with the workflow's secret. */
async function handleGET(request: Request, { params }: { params: Promise<{ id: string; n: string }> }) {
  if (!isBotRequest(request)) return jsonError(404, "Not found.");
  const { id, n } = await params;
  if ((await prisma.feedbackFix.count({ where: { feedbackId: id, status: { in: ["starting", "running"] } } })) === 0) return jsonError(404, "Not found.");
  return feedbackImageResponse(id, n);
}

export const GET = apiHandler(handleGET);
