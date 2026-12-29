import { NextResponse } from "next/server";
import { apiHandler, jsonError } from "@/lib/apiRoute";
import { feedbackOwnerSession } from "@/lib/feedbackOwner";
import { isMissingTable } from "@/lib/internShiftServer";
import { prisma } from "@/lib/prisma";

/** GET /api/admin/feedback/unread: { count } of submissions since the owner last opened the inbox, for the Admin badge. */
async function handleGET() {
  const userId = (await feedbackOwnerSession())?.user?.id;
  if (!userId) return jsonError(404, "Not found.");
  let count = 0;
  try {
    const seen = await prisma.feedbackInboxSeen.findUnique({ where: { userId } });
    count = await prisma.feedback.count({ where: seen ? { createdAt: { gt: seen.seenAt } } : {} });
  } catch (err) {
    if (!isMissingTable(err)) throw err; // no table yet: no badge, rather than one that can never be cleared
  }
  return NextResponse.json({ count }, { headers: { "Cache-Control": "no-store" } });
}

/** POST { asOf }: the owner has seen the inbox as it stood at `asOf`. Anything that arrived later stays unread. */
async function handlePOST(request: Request) {
  const userId = (await feedbackOwnerSession())?.user?.id;
  if (!userId) return jsonError(404, "Not found.");
  const body = (await request.json().catch(() => null)) as { asOf?: unknown } | null;
  const asOf = new Date(typeof body?.asOf === "string" ? body.asOf : NaN);
  if (!Number.isFinite(asOf.getTime()) || asOf.getTime() > Date.now() + 60_000) return jsonError(400, "Send the time the inbox was read.");
  await prisma.feedbackInboxSeen.upsert({ where: { userId }, create: { userId, seenAt: asOf }, update: {} });
  await prisma.feedbackInboxSeen.updateMany({ where: { userId, seenAt: { lt: asOf } }, data: { seenAt: asOf } }); // never moves back
  return NextResponse.json({ ok: true });
}

export const GET = apiHandler(handleGET);
export const POST = apiHandler(handlePOST);
