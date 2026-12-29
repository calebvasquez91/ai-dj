import { NextResponse } from "next/server";
import { apiHandler, jsonError } from "@/lib/apiRoute";
import { feedbackOwnerSession } from "@/lib/feedbackOwner";
import { prisma } from "@/lib/prisma";

const ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

/** PUT /api/admin/interns/:userId { intern?: boolean, endShift?: shift id }: marks an account as an intern's (or not, which ends its open shifts), or ends one shift. Owner only; a 404 for anyone else. */
async function handlePUT(request: Request, { params }: { params: Promise<{ userId: string }> }) {
  if (!(await feedbackOwnerSession())) return jsonError(404, "Not found.");
  const { userId } = await params;
  if (!ID_SHAPE.test(userId)) return jsonError(400, "That isn't an account id.");
  const body = (await request.json().catch(() => null)) as { intern?: unknown; endShift?: unknown } | null;
  if (typeof body?.intern !== "boolean" && !(typeof body?.endShift === "string" && ID_SHAPE.test(body.endShift))) return jsonError(400, "Say whether this account is an intern's.");

  if (body.intern === true) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) return jsonError(404, "That account is gone.");
    await prisma.internAccount.upsert({ where: { userId }, create: { userId }, update: {} });
  } else {
    if (body.intern === false) await prisma.internAccount.deleteMany({ where: { userId } });
    await prisma.internShift.updateMany({
      where: { userId, openKey: { not: null }, ...(body.intern === false ? {} : { id: body.endShift as string }) },
      data: { openKey: null, endedAt: new Date() },
    });
  }
  return NextResponse.json({ ok: true });
}

export const PUT = apiHandler(handlePUT);
