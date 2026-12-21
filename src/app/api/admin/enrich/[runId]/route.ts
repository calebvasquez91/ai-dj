// GET /api/admin/enrich/<run>?group=&status=&page=: one run for the review screen (summary, and a page of songs with their per-field proposals).
// PATCH: decisions { action: "approve-high" | "approve" | "skip", itemIds?, fields? } or an edit { edit: { itemId, field, value } }. Admin only.
import { NextResponse } from "next/server";
import { apiHandler, jsonError, notFound } from "@/lib/apiRoute";
import { requireAdmin } from "@/lib/enrich/guard";
import { enrichTablesReady } from "@/lib/enrich/prismaLibrary";
import { editProposal, runDetail, runSummary, setDecisionsBulk, type DecisionAction } from "@/lib/enrich/runStore";

type Ctx = { params: Promise<{ runId: string }> };

async function handleGET(request: Request, { params }: Ctx) {
  const admin = await requireAdmin();
  if ("response" in admin) return admin.response;
  if (!(await enrichTablesReady())) return jsonError(503, "Metadata enrichment is not set up yet.");
  const { runId } = await params;
  const q = new URL(request.url).searchParams;
  const page = Math.max(1, Math.min(100_000, Number(q.get("page")) || 1));
  const pageSize = [10, 25, 50].includes(Number(q.get("pageSize"))) ? Number(q.get("pageSize")) : 25;
  const detail = await runDetail(runId, { group: q.get("group") ?? undefined, status: q.get("status") ?? undefined, page, pageSize });
  if (!detail) return notFound("Run not found.");
  return NextResponse.json(detail, { headers: { "Cache-Control": "no-store" } });
}

async function handlePATCH(request: Request, { params }: Ctx) {
  const admin = await requireAdmin();
  if ("response" in admin) return admin.response;
  if (!(await enrichTablesReady())) return jsonError(503, "Metadata enrichment is not set up yet.");
  const { runId } = await params;
  const body = (await request.json().catch(() => null)) as { action?: unknown; group?: unknown; itemIds?: unknown; fields?: unknown; edit?: { itemId?: unknown; field?: unknown; value?: unknown } } | null;
  if (!body || typeof body !== "object") return jsonError(400, "Invalid request body.");
  if (body.edit) {
    if (typeof body.edit.itemId !== "string" || typeof body.edit.field !== "string") return jsonError(400, "Give the song and the field to edit.");
    const result = await editProposal(runId, body.edit.itemId, body.edit.field, body.edit.value);
    if (!result.ok) return jsonError(result.status, result.error);
    return NextResponse.json({ ok: true, summary: await runSummary(runId) });
  }
  if (body.action !== "approve-high" && body.action !== "approve" && body.action !== "skip") return jsonError(400, 'action must be "approve-high", "approve" or "skip".');
  const ids = Array.isArray(body.itemIds) && body.itemIds.every((i) => typeof i === "string") ? (body.itemIds as string[]).slice(0, 2000) : undefined;
  if (body.action !== "approve-high" && !ids) return jsonError(400, "Choose the songs.");
  const fields = Array.isArray(body.fields) && body.fields.every((f) => typeof f === "string") ? (body.fields as string[]) : undefined;
  const group = body.group === "high" || body.group === "medium" || body.group === "low" ? body.group : undefined;
  const changed = await setDecisionsBulk(runId, body.action as DecisionAction, ids, fields, group);
  return NextResponse.json({ changed, summary: await runSummary(runId) });
}

export const GET = apiHandler(handleGET);
export const PATCH = apiHandler(handlePATCH);
