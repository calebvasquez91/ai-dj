import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { lookupBpmFromDeezer } from "@/lib/deezerBpm";
import { apiHandler, notFound, unauthorized } from "@/lib/apiRoute";
import { handSetFields } from "@/lib/songTempoKey";

/**
 * Confidence assigned to a Deezer metadata match — above mix-engine.ts's
 * MIN_TEMPO_CONFIDENCE_FOR_TRUST (0.35) so it's trusted enough to drive
 * tempo-fit scoring, but honestly lower-tier than a real per-sample local
 * analysis or a user-verified tap-tempo (see TAP_BPM_CONFIDENCE in
 * lib/youtubeBpm.ts).
 */
const METADATA_BPM_CONFIDENCE = 0.5;

async function handlePOST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return unauthorized();

  const { id } = await params;
  const track = await prisma.track.findUnique({ where: { id } });
  if (!track) return notFound();
  if (track.source !== "youtube") {
    return NextResponse.json({ error: "Metadata BPM lookup only applies to YouTube tracks." }, { status: 400 });
  }

  // Already resolved (an earlier lookup, or a user's manual tap) — don't
  // let a repeat lookup ever clobber a higher-confidence tap-tempo value,
  // and don't waste a Deezer call re-confirming an existing match.
  if (track.bpm != null) {
    return NextResponse.json({ bpm: track.bpm, bpmConfidence: track.bpmConfidence, bpmSource: track.bpmSource });
  }

  const bpm = await lookupBpmFromDeezer(track.title, track.artist);
  if (bpm == null) {
    return NextResponse.json({ bpm: null, bpmConfidence: 0, bpmSource: null });
  }

  const updated = await prisma.track.update({
    where: { id },
    // A key set by hand keeps its marker.
    data: { bpm, bpmConfidence: METADATA_BPM_CONFIDENCE, bpmSource: handSetFields(track.bpmSource).key ? track.bpmSource : "metadata" },
  });
  return NextResponse.json({ bpm: updated.bpm, bpmConfidence: updated.bpmConfidence, bpmSource: updated.bpmSource });
}

export const POST = apiHandler(handlePOST);
