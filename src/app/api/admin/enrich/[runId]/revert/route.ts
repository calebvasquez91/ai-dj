// POST /api/admin/enrich/<run>/revert (admin only): "Revert this run". Puts back every old value the run replaced (kept 30 days after applying), except where a
// person has changed the field since (left as it is, and reported).
import { NextResponse } from "next/server";
import { apiHandler, jsonError } from "@/lib/apiRoute";
import { requireAdmin } from "@/lib/enrich/guard";
import { enrichTablesReady } from "@/lib/enrich/prismaLibrary";
import { revertRun } from "@/lib/enrich/runStore";

export const maxDuration = 60;

async function handlePOST(_request: Request, { params }: { params: Promise<{ runId: string }> }) {
  const admin = await requireAdmin();
  if ("response" in admin) return admin.response;
  if (!(await enrichTablesReady())) return jsonError(503, "Metadata enrichment is not set up yet.");
  const { runId } = await params;
  const result = await revertRun(runId, admin.userId);
  if (!result.ok) return jsonError(result.status, result.error);
  return NextResponse.json(result);
}

export const POST = apiHandler(handlePOST);
