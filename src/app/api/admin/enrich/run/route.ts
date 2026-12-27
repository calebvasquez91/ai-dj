// Works through queued enrichment songs. The admin screen calls it (POST) while a run is working; the scheduler calls it (GET or POST with
// `Authorization: Bearer $CRON_SECRET`, vercel.json runs it every minute) so a run finishes with nobody watching. A call takes a few songs inside a time budget
// and says whether there are more; MusicBrainz's one-request-a-second rule is held across calls by the database (genre/prismaServices.ts). Retry with
// backoff for a song whose source was busy is in runStore.drain.
import { NextResponse } from "next/server";
import { apiHandler, unauthorized } from "@/lib/apiRoute";
import { isScheduler, requireAdmin } from "@/lib/enrich/guard";
import { enrichTablesReady } from "@/lib/enrich/prismaLibrary";
import { drain } from "@/lib/enrich/runStore";

export const maxDuration = 60;

const SCHEDULER = { maxItems: 12, budgetMs: 40_000 };
const ADMIN = { maxItems: 4, budgetMs: 30_000 };

async function run(request: Request, schedulerOnly = false) {
  const scheduler = isScheduler(request);
  if (schedulerOnly && !scheduler) return unauthorized();
  if (!scheduler) {
    const admin = await requireAdmin();
    if ("response" in admin) return admin.response;
  }
  if (!(await enrichTablesReady())) return NextResponse.json({ ready: false, processed: 0, retrying: 0, failed: 0, more: false });
  const summary = await drain(scheduler ? SCHEDULER : ADMIN);
  return NextResponse.json({ ready: true, ...summary });
}

export const POST = apiHandler((request: Request) => run(request));
// A GET changes things, so only the scheduler's secret is accepted on it.
export const GET = apiHandler((request: Request) => run(request, true));
