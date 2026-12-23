import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canManagePlaylist } from "@/lib/playlistAccess";
import { recordAdminPlaylistAction } from "@/lib/adminAudit";
import { loadPlaylist, toPlaylistApiResponse } from "@/lib/playlistApi";
import { loadCoverMap } from "@/lib/enrich/coverMap";
import { loadUserTrackData } from "@/lib/trackUserData";
import { apiHandler, notFound, unauthorized } from "@/lib/apiRoute";

async function handlePOST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return unauthorized();

  const { id } = await params;
  const playlist = await prisma.playlist.findUnique({ where: { id } });
  if (!playlist || !canManagePlaylist(playlist.userId, session.user.id)) {
    return notFound();
  }

  const body = await request.json().catch(() => null);
  const trackId = typeof body?.trackId === "string" ? body.trackId : "";
  if (!trackId) return NextResponse.json({ error: "trackId is required." }, { status: 400 });

  const track = await prisma.track.findUnique({ where: { id: trackId } });
  if (!track) {
    return NextResponse.json({ error: "Track not found." }, { status: 404 });
  }

  // Reading the current max position and writing the new row are two
  // separate statements — without serializing them, adding several tracks
  // to the same playlist at once (e.g. a multi-select "add to playlist")
  // lets concurrent requests all read the same stale max and land on the
  // same position. A Postgres advisory lock scoped to this playlist id
  // makes concurrent adds to the SAME playlist queue up one at a time,
  // while adds to different playlists stay fully parallel.
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
    const last = await tx.playlistTrack.findFirst({
      where: { playlistId: id },
      orderBy: { position: "desc" },
    });
    await tx.playlistTrack.upsert({
      where: { playlistId_trackId: { playlistId: id, trackId } },
      create: { playlistId: id, trackId, position: (last?.position ?? -1) + 1 },
      update: {}, // already in the playlist — no-op, matches the old client-side "don't duplicate" check
    });
  });

  await recordAdminPlaylistAction({ actorId: session.user.id, action: "playlist.add-song", playlist, detail: `${track.title} - ${track.artist}` });
  const updated = await loadPlaylist(id);
  return NextResponse.json(toPlaylistApiResponse(updated!, await loadUserTrackData(session.user.id), await loadCoverMap()), { status: 201 });
}

export const POST = apiHandler(handlePOST);
