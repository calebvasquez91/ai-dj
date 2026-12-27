// GET / PUT /api/admin/enrich/settings (admin only): { autoEnrichNewUploads: boolean }. Off by default. When on, each new upload is queued in "missing-only" mode and
// its high-confidence results are applied (and logged, and revertable) as soon as they are found; the rest waits in that run for review.
import { NextResponse } from "next/server";
import { apiHandler, jsonError } from "@/lib/apiRoute";
import { requireAdmin } from "@/lib/enrich/guard";
import { enrichTablesReady } from "@/lib/enrich/prismaLibrary";
import { AUTO_SETTING, autoEnrichOn, setSetting } from "@/lib/enrich/runStore";

async function handleGET() {
  const admin = await requireAdmin();
  if ("response" in admin) return admin.response;
  const ready = await enrichTablesReady();
  return NextResponse.json({ ready, autoEnrichNewUploads: ready ? await autoEnrichOn() : false });
}

async function handlePUT(request: Request) {
  const admin = await requireAdmin();
  if ("response" in admin) return admin.response;
  const body = (await request.json().catch(() => null)) as { autoEnrichNewUploads?: unknown } | null;
  if (typeof body?.autoEnrichNewUploads !== "boolean") return jsonError(400, "autoEnrichNewUploads must be true or false.");
  if (!(await enrichTablesReady())) return jsonError(503, "Metadata enrichment is not set up yet: run prisma/enrichment.sql first.");
  await setSetting(AUTO_SETTING, body.autoEnrichNewUploads ? "on" : "off");
  return NextResponse.json({ autoEnrichNewUploads: body.autoEnrichNewUploads });
}

export const GET = apiHandler(handleGET);
export const PUT = apiHandler(handlePUT);
