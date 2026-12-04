import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getStorageBackend, deleteLocalFile, deleteBlobFile } from "@/lib/storage";
import { toTrackApiResponse } from "@/lib/trackApi";
import { apiHandler, notFound, unauthorized } from "@/lib/apiRoute";
import { cleanTags, cleanWaveformPeaks } from "@/lib/apiValidation";
import { isAdmin } from "@/lib/feedbackAdmin";
import { handSetFields, holdsNoMeasurement } from "@/lib/songTempoKey";
import { recordAdminLibraryDelete } from "@/lib/adminAudit";
import { recordAuditEvent, requestDeviceId } from "@/lib/telemetryServer";
import { loadOneUserTrackData, saveUserTrackData } from "@/lib/trackUserData";

/** The columns a song's analysis fills. */
const ANALYSIS_COLUMNS = new Set(["bpm", "bpmConfidence", "beatGridOffsetSec", "energyOnsetSec", "key", "keyConfidence", "camelotKey", "breakdownAtSec", "dropAtSec", "buildDropPairsJson", "waveformPeaksJson"]);

/** Any signed-in person can reach any song: the library is shared. (Who may change or delete one is decided per action below.) */
async function loadTrack(id: string) {
  return prisma.track.findUnique({ where: { id } });
}

function forbidden() {
  return NextResponse.json({ error: "Only the admin can do that." }, { status: 403 });
}

async function handlePATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return unauthorized();

  const { id } = await params;
  const existing = await loadTrack(id);
  if (!existing) return notFound();

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  // Whitelist exactly what's allowed to change — never trust arbitrary
  // client-supplied fields for a mass update.
  const data: Record<string, unknown> = {};
  // Each person's own: their must / do-not-play mark and hot cues live in TrackUserData, not on the shared song.
  const mine: { playPreference?: "must" | "do-not" | null; hotCueOverridesJson?: string | null } = {};
  if (body.playPreference === "do-not" && !isAdmin(session.user.id)) {
    // Do-not-play is the admin's alone: the button is not shown to anyone else, and the server says no too.
    return forbidden();
  }
  if (body.playPreference === "must" || body.playPreference === "do-not" || body.playPreference === null) {
    mine.playPreference = body.playPreference;
  }
  if (body.bpmSource === "metadata" || body.bpmSource === "tap" || body.bpmSource === null) {
    data.bpmSource = body.bpmSource;
  }
  if (body.analysis && typeof body.analysis === "object") {
    const a = body.analysis;
    if (typeof a.bpm === "number") data.bpm = a.bpm;
    if (typeof a.bpmConfidence === "number") data.bpmConfidence = a.bpmConfidence;
    if (typeof a.beatGridOffsetSec === "number") data.beatGridOffsetSec = a.beatGridOffsetSec;
    if (typeof a.energyOnsetSec === "number") data.energyOnsetSec = a.energyOnsetSec;
    if (typeof a.key === "string" || a.key === null) data.key = a.key;
    if (typeof a.keyConfidence === "number") data.keyConfidence = a.keyConfidence;
    if (typeof a.camelotKey === "string" || a.camelotKey === null) data.camelotKey = a.camelotKey;
    if (typeof a.breakdownAtSec === "number" || a.breakdownAtSec === null) data.breakdownAtSec = a.breakdownAtSec;
    if (typeof a.dropAtSec === "number" || a.dropAtSec === null) data.dropAtSec = a.dropAtSec;
    if (Array.isArray(a.buildDropPairs)) {
      const pairs = a.buildDropPairs.filter(
        (p: unknown): p is { buildAtSec: number; dropAtSec: number } =>
          typeof p === "object" &&
          p !== null &&
          typeof (p as { buildAtSec?: unknown }).buildAtSec === "number" &&
          typeof (p as { dropAtSec?: unknown }).dropAtSec === "number"
      );
      data.buildDropPairsJson = JSON.stringify(pairs);
    }
    const peaks = cleanWaveformPeaks(a.waveformPeaks);
    if (peaks) data.waveformPeaksJson = JSON.stringify(peaks);
  }
  if (Array.isArray(body.tags)) {
    // Tags are part of the shared song (they decide what is in the Spooky Music playlist for everybody): the admin's to change.
    if (!isAdmin(session.user.id)) return forbidden();
    data.tagsJson = JSON.stringify(cleanTags(body.tags));
  }
  if (body.hotCueOverrides && typeof body.hotCueOverrides === "object") {
    const sanitized: Record<string, number> = {};
    for (const [cueNumber, atSec] of Object.entries(body.hotCueOverrides)) {
      const n = Number(cueNumber);
      if (Number.isInteger(n) && n >= 1 && n <= 8 && typeof atSec === "number" && atSec >= 0) {
        sanitized[cueNumber] = atSec;
      }
    }
    mine.hotCueOverridesJson = JSON.stringify(sanitized);
  }
  if (body.lyricalFingerprint === null) {
    data.lyricalFingerprintJson = null;
  } else if (body.lyricalFingerprint && typeof body.lyricalFingerprint === "object") {
    const f = body.lyricalFingerprint;
    if (Array.isArray(f.words) && Array.isArray(f.moodTags)) {
      data.lyricalFingerprintJson = JSON.stringify({
        words: f.words.filter((w: unknown) => typeof w === "string"),
        moodTags: f.moodTags.filter((m: unknown) => typeof m === "string"),
      });
    }
  }

  if (Object.keys(data).length === 0 && Object.keys(mine).length === 0) {
    return NextResponse.json({ error: "No recognized fields to update." }, { status: 400 });
  }

  // The analysis, BPM source and lyric fingerprint belong to the song, not to a person: the first account to work one out
  // fills it in, and from then on only the admin can change it. Otherwise any signed-in account could overwrite what everybody
  // mixes with. A value sent for a field that is already filled is left as it is (the request still succeeds, since the client
  // only wants it cached), and an empty field is always filled.
  if (!isAdmin(session.user.id)) {
    // The empty stand-in a failed analysis once saved does not count as filled: a real analysis (one with a waveform) takes its place, whoever ran it.
    const replacesStandIn = holdsNoMeasurement(existing) && typeof data.waveformPeaksJson === "string" && data.waveformPeaksJson !== "[]";
    for (const column of Object.keys(data)) {
      if (replacesStandIn && ANALYSIS_COLUMNS.has(column)) continue;
      if ((existing as Record<string, unknown>)[column] != null) delete data[column];
    }
  }
  // A tempo or key the admin set by hand (Music catalog) stays as it is: the app's own re-analysis of the song must not write over it, whoever's
  // device ran it (the admin may otherwise overwrite analysis, so this is checked apart from the rule above).
  const hand = handSetFields(existing.bpmSource);
  if (hand.tempo || hand.key) {
    const locked = [...(hand.tempo ? ["bpm", "bpmConfidence"] : []), ...(hand.key ? ["key", "keyConfidence", "camelotKey"] : []), "bpmSource"];
    for (const column of locked) delete data[column];
  }

  const track = Object.keys(data).length > 0 ? await prisma.track.update({ where: { id }, data }) : existing;
  const userData =
    Object.keys(mine).length > 0
      ? await saveUserTrackData(session.user.id, id, mine)
      : await loadOneUserTrackData(session.user.id, id);
  return NextResponse.json(toTrackApiResponse(track, userData));
}

async function handleDELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return unauthorized();

  // Taking a song out of the app removes it for everybody, for good: only the admin may. Everyone else takes songs out of their
  // own playlists (which never touches the library).
  if (!isAdmin(session.user.id)) return forbidden();

  const { id } = await params;
  const existing = await loadTrack(id);
  if (!existing) return notFound();

  // Separated stems live in Blob under their own URLs; the StemSeparationJob
  // rows cascade away with the track, so grab the URLs first or they leak.
  const stemJobs = await prisma.stemSeparationJob.findMany({
    where: { trackId: id },
    select: { vocalsUrl: true, drumsUrl: true, bassUrl: true, otherUrl: true },
  });
  const stemUrls = stemJobs.flatMap((j) => [j.vocalsUrl, j.drumsUrl, j.bassUrl, j.otherUrl]).filter((u): u is string => !!u);

  // Row first, storage second: if the DB delete fails the track is still
  // fully playable (nothing was removed); the other order left a "ghost"
  // track whose audio was already gone. deleteMany (not delete) so a double
  // click / second tab racing us is a no-op rather than a P2025 error.
  const { count } = await prisma.track.deleteMany({ where: { id } });
  // The admin's deletions are logged (best effort, and only when this request did the delete).
  if (count > 0) {
    await recordAdminLibraryDelete({ actorId: session.user.id, track: existing });
    await recordAuditEvent({ eventType: "song_removed", actorId: session.user.id, deviceId: requestDeviceId(request), targetId: id, targetLabel: `${existing.artist} - ${existing.title}` });
  }

  // Best-effort: a storage-side failure (already gone, transient network
  // error, etc.) must not make an already-deleted track look undeletable.
  const cleanups: Promise<void>[] = [];
  cleanups.push(getStorageBackend() === "local" ? deleteLocalFile(existing.storageKey) : deleteBlobFile(existing.storageKey));
  if (getStorageBackend() === "blob") cleanups.push(...stemUrls.map((u) => deleteBlobFile(u)));
  const results = await Promise.allSettled(cleanups);
  for (const r of results) {
    if (r.status === "rejected") console.warn(`Failed to delete a storage object for track ${id}:`, r.reason);
  }

  return new NextResponse(null, { status: 204 });
}

export const PATCH = apiHandler(handlePATCH);
export const DELETE = apiHandler(handleDELETE);
