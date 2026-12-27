import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { apiHandler, jsonError, unauthorized } from "@/lib/apiRoute";
import { SHIFT_MIN_MINUTES, isInternName } from "@/lib/internShift";
import { clockIn, isInternAccount, loadClock } from "@/lib/internShiftServer";

const reply = (body: unknown) => NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });

/** GET /api/intern/clock: whether this account is an intern's, and its open shift. */
async function handleGET() {
  const userId = (await auth())?.user?.id;
  if (!userId) return unauthorized();
  return reply(await loadClock(userId));
}

/** POST { name }: clock in. PATCH { seconds }: how long the app was on screen since the last one, sent every 30 seconds while clocked in. Both answer the clock's new state. */
async function handlePOST(request: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return unauthorized();
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  if (!isInternName(body?.name)) return jsonError(400, "Pick your name from the list.");
  if (!(await isInternAccount(userId))) return jsonError(403, "This account isn't set up for the intern clock.");
  await clockIn(userId, body.name);
  return reply(await loadClock(userId));
}

async function handlePATCH(request: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return unauthorized();
  const body = (await request.json().catch(() => null)) as { seconds?: unknown } | null;
  return reply(await loadClock(userId, { onScreenSec: body?.seconds ?? 0 }));
}

/** DELETE: clock out. loadClock closes a shift that is complete, so one still open here is missing its time or its report. */
async function handleDELETE() {
  const userId = (await auth())?.user?.id;
  if (!userId) return unauthorized();
  const state = await loadClock(userId);
  if (state.shift) return jsonError(409, `Clocking out needs ${SHIFT_MIN_MINUTES} minutes in the app and your feedback.`);
  return reply(state);
}

export const GET = apiHandler(handleGET);
export const POST = apiHandler(handlePOST);
export const PATCH = apiHandler(handlePATCH);
export const DELETE = apiHandler(handleDELETE);
