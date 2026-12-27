// POST /api/admin/enrich (admin only): starts an enrichment run over a scope ("all", "missing-only", a playlist, or selected songs). dryRun defaults to TRUE:
// the run looks everything up and proposes, and nothing reaches the library until the admin reviews it and applies it (…/[runId]/apply). The songs are worked
// off in the background (…/run). GET: the dashboard (queue counts, per-source hit rates, recent runs, which keys are set).
import { NextResponse } from "next/server";
import { apiHandler, jsonError } from "@/lib/apiRoute";
import { requireAdmin } from "@/lib/enrich/guard";
import { enrichTablesReady } from "@/lib/enrich/prismaLibrary";
import { parseEnrichRequest } from "@/lib/enrich/request";
import { createRun, dashboard, getSetting, AUTO_SETTING, selectTrackIds } from "@/lib/enrich/runStore";
import { providerStatus } from "@/lib/enrich/server";

const NOT_READY = "Metadata enrichment is not set up yet: run prisma/enrichment.sql against the database first.";

async function handlePOST(request: Request) {
  const admin = await requireAdmin();
  if ("response" in admin) return admin.response;
  const parsed = parseEnrichRequest(await request.json().catch(() => null));
  if (!parsed.ok) return jsonError(400, parsed.error);
  if (!(await enrichTablesReady())) return jsonError(503, NOT_READY);
  const trackIds = await selectTrackIds(parsed);
  const { runId, queued } = await createRun({
    createdBy: admin.userId, kind: "manual", dryRun: parsed.dryRun, trackIds,
    scope: { scope: parsed.scope, ...(parsed.playlistId ? { playlistId: parsed.playlistId } : {}), ...(parsed.trackIds ? { selected: parsed.trackIds.length } : {}) },
  });
  return NextResponse.json({ runId, queued, dryRun: parsed.dryRun }, { status: 201 });
}

async function handleGET() {
  const admin = await requireAdmin();
  if ("response" in admin) return admin.response;
  if (!(await enrichTablesReady())) return NextResponse.json({ ready: false, providers: providerStatus() });
  const data = await dashboard();
  return NextResponse.json({ ready: true, ...data, autoEnrich: (await getSetting(AUTO_SETTING)) === "on", providers: providerStatus() }, { headers: { "Cache-Control": "no-store" } });
}

export const POST = apiHandler(handlePOST);
export const GET = apiHandler(handleGET);
