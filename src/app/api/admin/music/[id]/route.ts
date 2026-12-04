// PATCH /api/admin/music/<song id>: the admin's edit of one song from the Music catalog: artist, song name, BPM, key, tags. It changes the shared
// song, so every account sees it; each edit is logged (lib/adminAudit.ts). Genres have their own route (api/tracks/[id]/genre). Admin only.
//
// A rename also goes onto the song's play history (PlayEvent keeps its own copy of the title and artist), or the listening stats would list the one song
// twice. A BPM or key typed here is marked as set by hand (Track.bpmSource, per field: lib/songTempoKey.ts): it beats the file's tag in the mix, and the
// app's own re-analysis does not write over it (api/tracks/[id]).
import { NextResponse } from "next/server";
import { apiHandler, jsonError, notFound } from "@/lib/apiRoute";
import { feedbackOwnerSession } from "@/lib/feedbackOwner";
import { prisma } from "@/lib/prisma";
import { recordAdminLibraryEdit } from "@/lib/adminAudit";
import { MUSIC_SELECT, editsTempoOrKey, parseMusicEdit, toMusicRow } from "@/lib/adminMusic";
import { manualSourceFor } from "@/lib/songTempoKey";

async function handlePATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await feedbackOwnerSession();
  if (!session) return jsonError(404, "Not found.");
  const { id } = await params;

  const edit = parseMusicEdit(await request.json().catch(() => null));
  if (!edit.ok) return jsonError(400, edit.error);

  const before = await prisma.track.findUnique({ where: { id }, select: { id: true, artist: true, title: true, userId: true, bpm: true, key: true, bpmSource: true, tagsJson: true } });
  if (!before) return notFound("Song not found.");
  // Only the field that was typed is marked: the other keeps following the file's tag. A song nobody has played can be set too, to overrule a wrong tag.
  const data = editsTempoOrKey(edit.data)
    ? { ...edit.data, bpmSource: manualSourceFor(before.bpmSource, { tempo: edit.data.bpm !== undefined, key: edit.data.key !== undefined }) }
    : edit.data;
  const renamed = edit.data.artist !== undefined || edit.data.title !== undefined;
  const history = {
    ...(edit.data.artist !== undefined ? { artist: edit.data.artist } : {}),
    ...(edit.data.title !== undefined ? { title: edit.data.title } : {}),
  };
  const [updated] = await prisma.$transaction([
    prisma.track.update({ where: { id }, data, select: MUSIC_SELECT }),
    ...(renamed ? [prisma.playEvent.updateMany({ where: { trackId: id }, data: history })] : []),
  ]);
  await recordAdminLibraryEdit({ actorId: session.user.id, track: before, changed: edit.data });
  return NextResponse.json(toMusicRow(updated));
}

export const PATCH = apiHandler(handlePATCH);
