// A song's cover. PUT (multipart "file") replaces it, DELETE removes it (the song then shows its generated cover, and the enrichment job never puts one back).
// The admin and the account that added the song may; anyone else gets 403. The server checks the real type of the bytes (JPEG, PNG or GIF), the size and the
// pixel dimensions whatever the file says it is, resizes to 600 px and 120 px, and drops all metadata. A cover set here is "manual" and locked against the job.
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler, jsonError, notFound, unauthorized } from "@/lib/apiRoute";
import { CoverError, coverPath } from "@/lib/enrich/cover";
import { isMissingTable } from "@/lib/missingTable";
import { isAdmin } from "@/lib/feedbackAdmin";
import { prismaLibrary } from "@/lib/enrich/prismaLibrary";
import { setManualCover } from "@/lib/enrich/server";
import { recordAuditEvent, requestDeviceId } from "@/lib/telemetryServer";

const NOT_READY = "Cover art is not set up on this server yet.";

async function allowed(userId: string, trackId: string): Promise<{ response: Response } | { track: { id: string; userId: string; title: string; artist: string } }> {
  const track = await prisma.track.findUnique({ where: { id: trackId }, select: { id: true, userId: true, title: true, artist: true } });
  if (!track) return { response: notFound() };
  if (!isAdmin(userId) && track.userId !== userId) return { response: jsonError(403, "Only the admin or the account that added the song can change its cover.") };
  return { track };
}

async function handlePUT(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const session = await auth();
  if (!session) return unauthorized();
  const { id } = await params;
  const gate = await allowed(session.user.id, id);
  if ("response" in gate) return gate.response;
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return jsonError(400, "Choose a picture to upload.");
  try {
    const row = await setManualCover(id, new Uint8Array(await file.arrayBuffer()));
    await prismaLibrary.apply(id, { cover: row });
    await recordAuditEvent({ eventType: "cover_changed", actorId: session.user.id, deviceId: requestDeviceId(request), targetId: id, targetLabel: `${gate.track.artist} - ${gate.track.title}` });
    return NextResponse.json({ coverUrl: coverPath(row.hash, 600), thumbnailUrl: coverPath(row.hash, 120), coverSource: "manual" }, { status: 201 });
  } catch (err) {
    if (err instanceof CoverError) return jsonError(400, err.message);
    if (isMissingTable(err)) return jsonError(503, NOT_READY);
    throw err;
  }
}

async function handleDELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const session = await auth();
  if (!session) return unauthorized();
  const { id } = await params;
  const gate = await allowed(session.user.id, id);
  if ("response" in gate) return gate.response;
  try {
    // "none" (not no row): a cover removed on purpose is never put back by the job.
    await prismaLibrary.apply(id, { cover: { source: "none", hash: "", url600: "", url120: "", releaseMbid: null } });
  } catch (err) {
    if (isMissingTable(err)) return jsonError(503, NOT_READY);
    throw err;
  }
  await recordAuditEvent({ eventType: "cover_removed", actorId: session.user.id, deviceId: requestDeviceId(request), targetId: id, targetLabel: `${gate.track.artist} - ${gate.track.title}` });
  return new NextResponse(null, { status: 204 });
}

export const PUT = apiHandler(handlePUT);
export const DELETE = apiHandler(handleDELETE);
