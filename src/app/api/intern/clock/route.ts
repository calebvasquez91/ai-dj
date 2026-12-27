import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { apiHandler, jsonError, unauthorized } from "@/lib/apiRoute";
import { SHIFT_MIN_MINUTES, isInternName, parseBeat } from "@/lib/internShift";
import { clockIn, isInternAccount, loadClock } from "@/lib/internShiftServer";

const reply = (body: unknown) => NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });

/** Whose clock: the name this device clocked in with, or null when it hasn't. Interns can share an account, so the account alone doesn't say. */
const nameOf = (value: unknown) => (isInternName(value) ? value : null);
const nameInUrl = (request: Request) => nameOf(new URL(request.url).searchParams.get("name"));

/** GET /api/intern/clock?name=Mika: whether this account is an intern's, and the open shift under that name. */
async function handleGET(request: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return unauthorized();
  return reply(await loadClock(userId, nameInUrl(request)));
}

/** POST { name }: clock in. PATCH { name, source, total }: how long one open page has been on screen this shift, sent every 30 seconds while clocked in. Both answer the clock's new state. */
async function handlePOST(request: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return unauthorized();
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  if (!isInternName(body?.name)) return jsonError(400, "Pick your name from the list.");
  if (!(await isInternAccount(userId))) return jsonError(403, "This account isn't set up for the intern clock.");
  await clockIn(userId, body.name);
  return reply(await loadClock(userId, body.name));
}

async function handlePATCH(request: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return unauthorized();
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  return reply(await loadClock(userId, nameOf(body?.name), { beat: parseBeat(body) }));
}

/** DELETE ?name=Mika: clock out. loadClock closes a shift that is complete, so one still open here is missing its time or its report. */
async function handleDELETE(request: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return unauthorized();
  const state = await loadClock(userId, nameInUrl(request));
  if (state.shift) return jsonError(409, `Clocking out needs ${SHIFT_MIN_MINUTES} minutes in the app and your feedback.`);
  return reply(state);
}

export const GET = apiHandler(handleGET);
export const POST = apiHandler(handlePOST);
export const PATCH = apiHandler(handlePATCH);
export const DELETE = apiHandler(handleDELETE);
