import { NextResponse } from "next/server";
import { apiHandler, jsonError } from "@/lib/apiRoute";
import { FIX_ID_SHAPE, startFix } from "@/lib/feedbackBot";
import { feedbackOwnerSession } from "@/lib/feedbackOwner";
import { prisma } from "@/lib/prisma";

/** POST /api/admin/feedback/:id/fix: the owner's "Fix this" button. Starts the bot on one submission; a 404 for anyone else. */
async function handlePOST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await feedbackOwnerSession())) return jsonError(404, "Not found.");
  const { id } = await params;
  if (!FIX_ID_SHAPE.test(id)) return jsonError(400, "That isn't a feedback id.");
  if ((await prisma.feedback.count({ where: { id } })) === 0) return jsonError(404, "That feedback is gone.");
  const result = await startFix(id, "admin");
  if (result === "not-set-up") return jsonError(503, "The bot isn't set up yet.");
  if (result === "failed") return jsonError(502, "GitHub didn't start the bot. Check its token.");
  return NextResponse.json({ result }, { status: 202 });
}

export const POST = apiHandler(handlePOST);
