/**
 * The database side of the enrichment job: runs and their items (the throttled queue), the review decisions, applying a run, the audit log with its
 * 30-day undo, the dashboard counts and the admin settings. Server-only. Nothing here writes the library except applyRun / revertRun, and those only
 * through library.ts, which has no way to write a genre. A DRY RUN writes only EnrichRun / EnrichItem rows (the job's own bookkeeping).
 */
import { prisma } from "@/lib/prisma";
import { recordAuditEvent } from "@/lib/telemetryServer";
import { BACKOFF_BASE_MS, BACKOFF_MAX_MS, MAX_JOB_ATTEMPTS, STALE_RUNNING_MS } from "@/lib/genre/constants";
import { gatherEvidence } from "@/lib/enrich/gather";
import { ApplyInterrupted, applyProposals, revertChanges, snapshotOf, type Change } from "@/lib/enrich/library";
import { coverFromRow, metaFromRow, parseJsonArray, prismaLibrary } from "@/lib/enrich/prismaLibrary";
import { buildProposals, needsEnrichment } from "@/lib/enrich/proposal";
import { buildServices, coverMaker, gatherDepsFor } from "@/lib/enrich/server";
import type { EnrichRequest } from "@/lib/enrich/request";
import { parseEditedValue } from "@/lib/enrich/edit";
import { isEnrichField, type ConfidenceGroup, type Decision, type EnrichField, type FieldProposal, type SourceLog } from "@/lib/enrich/types";
import type { ProviderInput } from "@/lib/genre/types";

/** How long an applied run's undo information is kept. */
export const KEEP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** An automatic run (new uploads) collects songs for this long before a new one is started. */
const AUTO_RUN_WINDOW_MS = 6 * 60 * 60 * 1000;
export const AUTO_SETTING = "autoEnrichNewUploads";

const backoff = (attempts: number) => Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts));
const GROUP_RANK: Record<ConfidenceGroup, number> = { high: 0, medium: 1, low: 2 };

export function parseProposals(json: string): FieldProposal[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v as FieldProposal[]).filter((p) => p && isEnrichField(p.field)) : [];
  } catch {
    return [];
  }
}
function parseSources(json: string): SourceLog[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v as SourceLog[]) : [];
  } catch {
    return [];
  }
}

/** The lowest-confidence group among a song's proposals, "none" with no proposals. */
export function groupNameOf(proposals: readonly FieldProposal[]): ConfidenceGroup | "none" {
  if (proposals.length === 0) return "none";
  return proposals.reduce((worst, p) => (GROUP_RANK[p.group] > GROUP_RANK[worst] ? p.group : worst), proposals[0].group);
}

// ---- settings -------------------------------------------------------------------------------------------------------------------------------

export async function getSetting(key: string): Promise<string | null> {
  try {
    return (await prisma.enrichSetting.findUnique({ where: { key } }))?.value ?? null;
  } catch {
    return null;
  }
}
export async function setSetting(key: string, value: string): Promise<void> {
  await prisma.enrichSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}
export async function autoEnrichOn(): Promise<boolean> {
  return (await getSetting(AUTO_SETTING)) === "on";
}

// ---- starting a run ------------------------------------------------------------------------------------------------------------------------

const PAGE = 400;

/** The songs a request covers. "missing-only" keeps those with something the job could fill (no genre read or written). */
export async function selectTrackIds(req: Extract<EnrichRequest, { ok: true }>): Promise<string[]> {
  if (req.scope === "selected") return (await prisma.track.findMany({ where: { source: "local", id: { in: req.trackIds ?? [] } }, select: { id: true } })).map((t) => t.id);
  if (req.scope === "playlist") {
    const rows = await prisma.playlistTrack.findMany({ where: { playlistId: req.playlistId, track: { source: "local" } }, select: { trackId: true } });
    return [...new Set(rows.map((r) => r.trackId))];
  }
  const ids: string[] = [];
  for (let cursor: string | undefined; ; ) {
    const rows = await prisma.track.findMany({
      where: { source: "local" },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      select: { id: true, title: true, artist: true, durationSec: true, tagsJson: true, bpm: true, meta: true, cover: true, genreInfo: { select: { genre: true, status: true } } },
    });
    if (rows.length === 0) break;
    for (const t of rows) {
      if (req.scope === "all") ids.push(t.id);
      else if (needsEnrichment(snapshotOf({ id: t.id, title: t.title, artist: t.artist, durationSec: t.durationSec, tags: parseJsonArray(t.tagsJson), genre: t.genreInfo?.genre ?? null, genreStatus: t.genreInfo?.status ?? null, bpm: t.bpm, energy: null, meta: t.meta ? metaFromRow(t.meta) : null, cover: t.cover ? coverFromRow(t.cover) : null }))) ids.push(t.id);
    }
    cursor = rows[rows.length - 1].id;
    if (rows.length < PAGE) break;
  }
  return ids;
}

export async function createRun(args: { createdBy: string; kind: "manual" | "auto"; scope: unknown; dryRun: boolean; trackIds: string[] }): Promise<{ runId: string; queued: number }> {
  const tracks = args.trackIds.length ? await prisma.track.findMany({ where: { id: { in: args.trackIds } }, select: { id: true, artist: true, title: true } }) : [];
  const run = await prisma.enrichRun.create({
    data: {
      createdBy: args.createdBy, kind: args.kind, scopeJson: JSON.stringify(args.scope), dryRun: args.dryRun,
      // A run with nothing to do is ready at once.
      status: tracks.length === 0 ? "ready" : "running", ...(tracks.length === 0 ? { finishedAt: new Date() } : {}),
    },
  });
  for (let i = 0; i < tracks.length; i += 1000) {
    await prisma.enrichItem.createMany({ data: tracks.slice(i, i + 1000).map((t) => ({ runId: run.id, trackId: t.id, titleLabel: `${t.artist} - ${t.title}`.slice(0, 300) })) });
  }
  return { runId: run.id, queued: tracks.length };
}

/** For a new upload: when the admin has switched "Auto-enrich new uploads" on, adds the songs to an open automatic run (a dry-run-free "missing-only" run). Never throws. */
export async function queueAutoEnrich(trackIds: readonly string[]): Promise<number> {
  try {
    if (trackIds.length === 0 || !(await autoEnrichOn())) return 0;
    const since = new Date(Date.now() - AUTO_RUN_WINDOW_MS);
    const open = await prisma.enrichRun.findFirst({ where: { kind: "auto", status: "running", createdAt: { gt: since } }, orderBy: { createdAt: "desc" } });
    const tracks = await prisma.track.findMany({ where: { id: { in: [...trackIds] } }, select: { id: true, artist: true, title: true } });
    if (tracks.length === 0) return 0;
    const runId = open?.id ?? (await prisma.enrichRun.create({ data: { createdBy: "auto", kind: "auto", scopeJson: JSON.stringify({ scope: "missing-only", auto: true }), dryRun: false } })).id;
    await prisma.enrichItem.createMany({ data: tracks.map((t) => ({ runId, trackId: t.id, titleLabel: `${t.artist} - ${t.title}`.slice(0, 300) })) });
    return tracks.length;
  } catch {
    return 0;
  }
}

// ---- the queue ----------------------------------------------------------------------------------------------------------------------------

async function claim(limit: number) {
  const now = new Date();
  const stale = new Date(now.getTime() - STALE_RUNNING_MS);
  const due = await prisma.enrichItem.findMany({
    where: { run: { status: "running" }, OR: [{ status: "queued", runAfter: { lte: now } }, { status: "running", startedAt: { lt: stale } }] },
    orderBy: [{ runAfter: "asc" }, { id: "asc" }],
    take: limit,
    select: { id: true, runId: true, trackId: true, attempts: true, status: true },
  });
  const got: typeof due = [];
  for (const item of due) {
    // Optimistic claim: only one caller wins a given item.
    const r = await prisma.enrichItem.updateMany({ where: { id: item.id, status: item.status }, data: { status: "running", startedAt: new Date() } });
    if (r.count === 1) got.push(item);
  }
  return got;
}

async function processItem(item: { id: string; runId: string; trackId: string; attempts: number }, services: ReturnType<typeof buildServices>): Promise<"done" | "retry" | "failed"> {
  const record = await prismaLibrary.load(item.trackId);
  const t = record ? await prisma.track.findUnique({ where: { id: item.trackId }, select: { source: true, storageKey: true, mimeType: true } }) : null;
  if (!record || !t) {
    await prisma.enrichItem.update({ where: { id: item.id }, data: { status: "done", finishedAt: new Date(), proposalJson: "[]", groupName: "none", lastError: "the song no longer exists" } });
    return "done";
  }
  const snapshot = snapshotOf(record);
  const input: ProviderInput = {
    trackId: record.id, title: record.title, artist: record.artist, durationSec: record.durationSec, source: t.source === "youtube" ? "youtube" : "local",
    ...(t.source === "local" ? { storageKey: t.storageKey, mimeType: t.mimeType } : {}),
  };
  const gathered = await gatherEvidence(snapshot, input, gatherDepsFor(input, services));
  const built = buildProposals(snapshot, gathered.evidence);
  const tries = item.attempts + 1;
  // A source that was only busy may have been the one that knew: try again later (what answered is cached, so a retry is cheap).
  if (gathered.transient.length > 0 && built.proposals.length === 0 && !built.complete && tries < MAX_JOB_ATTEMPTS) {
    await prisma.enrichItem.update({ where: { id: item.id }, data: { status: "queued", attempts: tries, runAfter: new Date(Date.now() + backoff(item.attempts)), lastError: `temporary failure: ${gathered.transient.join(", ")}` } });
    return "retry";
  }
  const preview = gathered.evidence.cover?.previewDataUrl ?? null;
  const proposals = built.proposals.map((p) => (p.field === "cover" && p.proposed && typeof p.proposed === "object" && !Array.isArray(p.proposed) ? { ...p, proposed: { ...(p.proposed as object), previewDataUrl: undefined } } : p)) as FieldProposal[];
  await prisma.enrichItem.update({
    where: { id: item.id },
    data: {
      status: built.unmatched ? "unmatched" : "done", attempts: tries, finishedAt: new Date(), lastError: null,
      proposalJson: JSON.stringify(proposals), sourcesJson: JSON.stringify(gathered.sources),
      matchConfidence: gathered.evidence.match?.confidence ?? null, groupName: groupNameOf(proposals), previewDataUrl: preview,
    },
  });
  return "done";
}

/** After an item finishes: a run with nothing queued or running is ready; one that is not a dry run then applies its high-confidence proposals. */
async function finalizeRun(runId: string): Promise<void> {
  const open = await prisma.enrichItem.count({ where: { runId, status: { in: ["queued", "running"] } } });
  if (open > 0) return;
  const run = await prisma.enrichRun.findUnique({ where: { id: runId } });
  if (!run || run.status !== "running") return;
  await prisma.enrichRun.update({ where: { id: runId }, data: { status: "ready", finishedAt: new Date() } });
  if (!run.dryRun) {
    await setDecisionsBulk(runId, "approve-high");
    await applyRun(runId, run.createdBy);
  }
}

export interface DrainSummary {
  processed: number;
  retrying: number;
  failed: number;
  more: boolean;
}

/** Works through due items in the background, a few at a time within a time budget (called by the scheduler and by the admin screen). */
export async function drain(opts: { maxItems: number; budgetMs: number }): Promise<DrainSummary> {
  const started = Date.now();
  const summary: DrainSummary = { processed: 0, retrying: 0, failed: 0, more: false };
  const services = buildServices();
  const items = await claim(opts.maxItems);
  const touched = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (Date.now() - started > opts.budgetMs) {
      // Out of time: put the rest back without counting a try.
      await prisma.enrichItem.updateMany({ where: { id: { in: items.slice(i).map((x) => x.id) }, status: "running" }, data: { status: "queued" } });
      summary.more = true;
      break;
    }
    try {
      const outcome = await processItem(item, services);
      if (outcome === "retry") summary.retrying++;
      else summary.processed++;
    } catch (err) {
      const message = err instanceof Error ? err.message.slice(0, 300) : "error";
      const tries = item.attempts + 1;
      if (tries >= MAX_JOB_ATTEMPTS) {
        await prisma.enrichItem.update({ where: { id: item.id }, data: { status: "error", attempts: tries, lastError: message, finishedAt: new Date() } });
        summary.failed++;
      } else {
        await prisma.enrichItem.update({ where: { id: item.id }, data: { status: "queued", attempts: tries, lastError: message, runAfter: new Date(Date.now() + backoff(item.attempts)) } });
        summary.retrying++;
      }
    }
    touched.add(item.runId);
  }
  for (const runId of touched) await finalizeRun(runId).catch((err) => console.warn("Could not finish an enrichment run:", err));
  if (!summary.more) summary.more = items.length >= opts.maxItems;
  await purgeExpired().catch(() => undefined);
  return summary;
}

// ---- review -------------------------------------------------------------------------------------------------------------------------------

export type DecisionAction = "approve-high" | "approve" | "skip";

/** Sets decisions. approve-high: every pending high proposal of the run. approve / skip: the given songs (optionally just some fields). Applied proposals are left alone. */
export async function setDecisionsBulk(runId: string, action: DecisionAction, itemIds?: string[], fields?: string[], group?: ConfidenceGroup): Promise<number> {
  const items = await prisma.enrichItem.findMany({ where: { runId, ...(itemIds ? { id: { in: itemIds } } : {}), groupName: { not: "none" } }, select: { id: true, proposalJson: true } });
  let changed = 0;
  for (const item of items) {
    const proposals = parseProposals(item.proposalJson);
    let touched = false;
    for (const p of proposals) {
      if (p.applied) continue;
      if (fields && !fields.includes(p.field)) continue;
      if (group && p.group !== group) continue;
      let next: Decision | null = null;
      if (action === "approve-high") next = p.group === "high" && p.decision === "pending" ? "approved" : null;
      else next = action === "approve" ? "approved" : "skipped";
      if (next && p.decision !== next) {
        p.decision = next;
        touched = true;
        changed++;
      }
    }
    if (touched) await prisma.enrichItem.update({ where: { id: item.id }, data: { proposalJson: JSON.stringify(proposals) } });
  }
  return changed;
}

/** The admin's typed value for one field of one song: replaces that field's proposal (or adds one, for a song nothing matched). Stored as source "manual", approved. */
export async function editProposal(runId: string, itemId: string, field: string, raw: unknown): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  if (!isEnrichField(field)) return { ok: false, error: "That field cannot be edited here.", status: 400 };
  const parsed = parseEditedValue(field, raw);
  if (!parsed.ok) return { ok: false, error: parsed.error, status: 400 };
  const item = await prisma.enrichItem.findFirst({ where: { id: itemId, runId } });
  if (!item) return { ok: false, error: "Not found.", status: 404 };
  const record = await prismaLibrary.load(item.trackId);
  if (!record) return { ok: false, error: "The song no longer exists.", status: 404 };
  const proposals = parseProposals(item.proposalJson);
  const existing = proposals.find((p) => p.field === field);
  const current = existing?.current ?? currentValueOf(record, field);
  const entry: FieldProposal = { field, current, proposed: parsed.value, source: "manual", confidence: 1, group: "high", decision: "approved", edited: true };
  const next = existing ? proposals.map((p) => (p.field === field ? entry : p)) : [...proposals, entry];
  await prisma.enrichItem.update({ where: { id: itemId }, data: { proposalJson: JSON.stringify(next), groupName: groupNameOf(next), ...(item.status === "unmatched" ? { status: "done" } : {}) } });
  return { ok: true };
}

function currentValueOf(record: NonNullable<Awaited<ReturnType<typeof prismaLibrary.load>>>, field: EnrichField): FieldProposal["current"] {
  switch (field) {
    case "title": return record.title;
    case "artist": return record.artist;
    case "tags": return record.tags;
    case "year": return { originalYear: record.meta?.originalYear ?? null, extra: record.meta?.extraYears ?? [] };
    case "cover": return null;
    default: return record.meta?.[field] ?? null;
  }
}

export interface RunSummary {
  songs: number;
  matched: number;
  unmatched: number;
  errors: number;
  pending: number;
  /** Fields that would be written now: approved and not yet applied. */
  fieldsApproved: number;
  fieldsApplied: number;
  groups: Record<ConfidenceGroup, number>;
}

export async function runSummary(runId: string): Promise<RunSummary> {
  const items = await prisma.enrichItem.findMany({ where: { runId }, select: { status: true, proposalJson: true } });
  const out: RunSummary = { songs: items.length, matched: 0, unmatched: 0, errors: 0, pending: 0, fieldsApproved: 0, fieldsApplied: 0, groups: { high: 0, medium: 0, low: 0 } };
  for (const item of items) {
    if (item.status === "queued" || item.status === "running") out.pending++;
    else if (item.status === "unmatched") out.unmatched++;
    else if (item.status === "error") out.errors++;
    const proposals = parseProposals(item.proposalJson);
    if (item.status === "done" && proposals.length > 0) out.matched++;
    for (const p of proposals) {
      out.groups[p.group]++;
      if (p.applied) out.fieldsApplied++;
      else if (p.decision === "approved") out.fieldsApproved++;
    }
  }
  return out;
}

export async function runDetail(runId: string, opts: { group?: string; status?: string; page: number; pageSize: number }) {
  const run = await prisma.enrichRun.findUnique({ where: { id: runId } });
  if (!run) return null;
  const where = {
    runId,
    ...(opts.status === "unmatched" ? { status: "unmatched" } : opts.status === "error" ? { status: "error" } : opts.status === "pending" ? { status: { in: ["queued", "running"] } } : {}),
    // A song is listed under every confidence group one of its fields is in (the tab counts are fields), so the list matches the numbers on the tabs.
    ...(opts.group === "high" || opts.group === "medium" || opts.group === "low" ? { proposalJson: { contains: `"group":"${opts.group}"` } } : {}),
  };
  const [total, rows, summary] = await Promise.all([
    prisma.enrichItem.count({ where }),
    prisma.enrichItem.findMany({ where, orderBy: [{ titleLabel: "asc" }, { id: "asc" }], skip: (opts.page - 1) * opts.pageSize, take: opts.pageSize }),
    runSummary(runId),
  ]);
  return {
    run: { id: run.id, kind: run.kind, dryRun: run.dryRun, status: run.status, createdAt: run.createdAt, finishedAt: run.finishedAt, appliedAt: run.appliedAt, revertedAt: run.revertedAt, keepUntil: run.keepUntil, scope: JSON.parse(run.scopeJson) as unknown },
    summary,
    total,
    page: opts.page,
    pages: Math.max(1, Math.ceil(total / opts.pageSize)),
    items: rows.map((r) => ({ id: r.id, trackId: r.trackId, label: r.titleLabel, status: r.status, matchConfidence: r.matchConfidence, group: r.groupName, lastError: r.lastError, proposals: parseProposals(r.proposalJson), sources: parseSources(r.sourcesJson), preview: r.previewDataUrl })),
  };
}

// ---- applying and undoing ---------------------------------------------------------------------------------------------------------------------

export type ApplyResult = { ok: true; songs: number; fields: number; skipped: { trackId: string; field: string; reason: string }[] } | { ok: false; status: number; error: string };

export async function applyRun(runId: string, actorId: string): Promise<ApplyResult> {
  const run = await prisma.enrichRun.findUnique({ where: { id: runId } });
  if (!run) return { ok: false, status: 404, error: "Not found." };
  if (run.revertedAt) return { ok: false, status: 409, error: "This run was reverted; start a new one." };
  if (run.status === "running") return { ok: false, status: 409, error: "The run is still working through its songs." };
  const items = await prisma.enrichItem.findMany({ where: { runId, groupName: { not: "none" } }, select: { id: true, trackId: true, proposalJson: true } });
  const work = items.map((i) => ({ id: i.id, trackId: i.trackId, proposals: parseProposals(i.proposalJson) })).filter((i) => i.proposals.some((p) => p.decision === "approved" && !p.applied));
  // Each change is logged BEFORE it is written (and the log row taken back if the write fails), so a failure part-way never leaves a written change without its
  // audit row and undo data. What was written up to a failure is still saved below (flags, applied time), so "Revert this run" works on a partly applied run
  // and a second Apply carries on with what is left.
  const record = async (c: Change) => {
    const row = await prisma.enrichChange.create({ data: { runId, trackId: c.trackId, field: c.field, oldJson: JSON.stringify(c.old), newJson: JSON.stringify(c.new), actorId }, select: { id: true } });
    return async () => {
      await prisma.enrichChange.delete({ where: { id: row.id } });
    };
  };
  let failure: unknown = null;
  let outcome: { changes: Change[]; skipped: { trackId: string; field: string; reason: string }[] };
  try {
    outcome = await applyProposals({ lib: prismaLibrary, makeCover: coverMaker(), record }, work.map((w) => ({ trackId: w.trackId, proposals: w.proposals.filter((p) => !p.applied) })));
  } catch (err) {
    if (!(err instanceof ApplyInterrupted)) throw err;
    failure = err.cause;
    outcome = { changes: err.outcome.changes, skipped: [] };
  }

  const appliedKey = new Set(outcome.changes.map((c) => `${c.trackId}:${c.field}`));
  const skippedKey = new Map(outcome.skipped.map((s) => [`${s.trackId}:${s.field}`, s.reason]));
  for (const w of work) {
    const next = w.proposals.map((p) => {
      if (p.decision !== "approved" || p.applied) return p;
      const key = `${w.trackId}:${p.field}`;
      if (appliedKey.has(key)) return { ...p, applied: true };
      // After a failure the rest were never tried: they stay approved, for the next Apply.
      if (failure) return p;
      return { ...p, decision: "skipped" as const, note: `not applied: ${skippedKey.get(key) ?? "unknown"}` };
    });
    await prisma.enrichItem.update({ where: { id: w.id }, data: { proposalJson: JSON.stringify(next) } });
  }
  if (!failure || outcome.changes.length > 0) {
    await prisma.enrichRun.update({ where: { id: runId }, data: { ...(failure ? {} : { status: "applied" }), appliedAt: new Date(), appliedBy: actorId, keepUntil: new Date(Date.now() + KEEP_DAYS * DAY_MS) } });
  }
  if (failure) throw failure;
  const songs = new Set(outcome.changes.map((c) => c.trackId)).size;
  await recordAuditEvent({ eventType: "metadata_enriched", actorId: actorId === "auto" ? run.createdBy : actorId, deviceId: null, targetId: runId, targetLabel: `${outcome.changes.length} fields on ${songs} songs` });
  return { ok: true, songs, fields: outcome.changes.length, skipped: outcome.skipped };
}

export type RevertResult = { ok: true; reverted: number; skipped: { trackId: string; field: string; reason: string }[] } | { ok: false; status: number; error: string };

export async function revertRun(runId: string, actorId: string): Promise<RevertResult> {
  const run = await prisma.enrichRun.findUnique({ where: { id: runId } });
  if (!run) return { ok: false, status: 404, error: "Not found." };
  if (!run.appliedAt) return { ok: false, status: 409, error: "Nothing was applied in this run." };
  if (run.revertedAt) return { ok: false, status: 409, error: "This run was already reverted." };
  if (run.keepUntil && run.keepUntil.getTime() < Date.now()) return { ok: false, status: 410, error: `The undo information is kept ${KEEP_DAYS} days and has expired.` };
  const rows = await prisma.enrichChange.findMany({ where: { runId, revertedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const changes: Change[] = rows.map((r) => ({ id: r.id, trackId: r.trackId, field: r.field as EnrichField, old: JSON.parse(r.oldJson), new: JSON.parse(r.newJson) }));
  const outcome = await revertChanges(prismaLibrary, changes);
  const ids = outcome.reverted.map((c) => c.id).filter((id): id is string => !!id);
  if (ids.length > 0) await prisma.enrichChange.updateMany({ where: { id: { in: ids } }, data: { revertedAt: new Date() } });
  await prisma.enrichRun.update({ where: { id: runId }, data: { revertedAt: new Date(), revertedBy: actorId } });
  await recordAuditEvent({ eventType: "metadata_reverted", actorId, deviceId: null, targetId: runId, targetLabel: `${outcome.reverted.length} fields put back` });
  return { ok: true, reverted: outcome.reverted.length, skipped: outcome.skipped };
}

/** Deletes the undo information of runs past their 30 days. */
export async function purgeExpired(): Promise<void> {
  const expired = await prisma.enrichRun.findMany({ where: { keepUntil: { lt: new Date() } }, select: { id: true } });
  if (expired.length > 0) await prisma.enrichChange.deleteMany({ where: { runId: { in: expired.map((r) => r.id) } } });
}

// ---- dashboard ----------------------------------------------------------------------------------------------------------------------------

export async function dashboard() {
  const [runs, byStatus, recent] = await Promise.all([
    prisma.enrichRun.findMany({ orderBy: { createdAt: "desc" }, take: 15 }),
    prisma.enrichItem.groupBy({ by: ["status"], where: { run: { status: { in: ["running", "ready", "applied"] } } }, _count: { _all: true } }),
    prisma.enrichItem.findMany({ where: { status: { in: ["done", "unmatched"] }, finishedAt: { not: null } }, orderBy: { finishedAt: "desc" }, take: 500, select: { sourcesJson: true } }),
  ]);
  const count = (s: string) => byStatus.find((b) => b.status === s)?._count._all ?? 0;
  const rates = new Map<string, { ran: number; hit: number }>();
  for (const item of recent) {
    for (const s of parseSources(item.sourcesJson)) {
      if (!s.ran) continue;
      const r = rates.get(s.source) ?? { ran: 0, hit: 0 };
      r.ran++;
      if (s.hit) r.hit++;
      rates.set(s.source, r);
    }
  }
  return {
    counts: { queued: count("queued"), running: count("running"), matched: count("done"), unmatched: count("unmatched"), errors: count("error") },
    hitRates: [...rates.entries()].map(([source, r]) => ({ source, ran: r.ran, hit: r.hit, rate: r.ran ? r.hit / r.ran : 0 })).sort((a, b) => b.ran - a.ran),
    runs: runs.map((r) => ({ id: r.id, kind: r.kind, dryRun: r.dryRun, status: r.status, createdAt: r.createdAt, appliedAt: r.appliedAt, revertedAt: r.revertedAt, keepUntil: r.keepUntil, scope: JSON.parse(r.scopeJson) as unknown })),
  };
}
