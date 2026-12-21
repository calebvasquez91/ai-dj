// POST /api/admin/enrich/<run>/apply (admin only): writes the approved proposals, logs every change (who, when, field, old, new) and keeps the old values
// for 30 days so the run can be reverted. Only approved proposals are written, only into fields that are still empty and not locked, and never the genre.
import { NextResponse } from "next/server";
import { apiHandler, jsonError } from "@/lib/apiRoute";
import { requireAdmin } from "@/lib/enrich/guard";
import { enrichTablesReady } from "@/lib/enrich/prismaLibrary";
import { applyRun } from "@/lib/enrich/runStore";

export const maxDuration = 60;

async function handlePOST(_request: Request, { params }: { params: Promise<{ runId: string }> }) {
  const admin = await requireAdmin();
  if ("response" in admin) return admin.response;
  if (!(await enrichTablesReady())) return jsonError(503, "Metadata enrichment is not set up yet.");
  const { runId } = await params;
  const result = await applyRun(runId, admin.userId);
  if (!result.ok) return jsonError(result.status, result.error);
  return NextResponse.json(result);
}

export const POST = apiHandler(handlePOST);
