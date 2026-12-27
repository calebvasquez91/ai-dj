// Server-only. The intern clock's reads and writes (rules in lib/internShift.ts). Until prisma/intern-feedback.sql has been run nobody is an intern.
import { prisma } from "@/lib/prisma";
import { NO_CLOCK, beatCredit, timeServed, type ClockState, type InternName } from "@/lib/internShift";

const errorCode = (err: unknown) => (typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined);
export const isMissingTable = (err: unknown) => errorCode(err) === "P2021";
export const isUniqueClash = (err: unknown) => errorCode(err) === "P2002";

export async function isInternAccount(userId: string): Promise<boolean> {
  try {
    return (await prisma.internAccount.findUnique({ where: { userId }, select: { userId: true } })) !== null;
  } catch (err) {
    if (isMissingTable(err)) return false;
    throw err;
  }
}

export const openShift = (userId: string) => prisma.internShift.findUnique({ where: { openKey: userId } });

/** Closes the shift if it is still open. Safe to call twice. */
export async function closeShift(id: string, now = new Date()): Promise<void> {
  await prisma.internShift.updateMany({ where: { id, openKey: { not: null } }, data: { openKey: null, endedAt: now } });
}

/**
 * Where the account's clock stands. With `onScreenSec` (a heartbeat: how long the app was on screen since the last one) that is credited first. A
 * shift with its 30 minutes served and its report in is closed here.
 */
export async function loadClock(userId: string, { onScreenSec, now = new Date() }: { onScreenSec?: unknown; now?: Date } = {}): Promise<ClockState> {
  if (!(await isInternAccount(userId))) return NO_CLOCK;
  let shift = await openShift(userId);
  // Written only if no other beat got in first (a second tab, or two close together): then it is worked out again from what that one left.
  for (let tries = 0; shift && onScreenSec !== undefined && tries < 3; tries++) {
    const credit = beatCredit(shift.lastBeatAt, now, onScreenSec);
    const lastBeatAt = now > shift.lastBeatAt ? now : shift.lastBeatAt;
    const { count } = await prisma.internShift.updateMany({
      where: { id: shift.id, openKey: { not: null }, lastBeatAt: shift.lastBeatAt },
      data: { activeSec: { increment: credit }, lastBeatAt },
    });
    if (count > 0) {
      shift = { ...shift, activeSec: shift.activeSec + credit };
      break;
    }
    shift = await openShift(userId);
  }
  if (!shift) return { isIntern: true, shift: null };
  const { activeSec } = shift;
  const reported = shift.finding !== null;
  if (reported && timeServed(activeSec)) {
    await closeShift(shift.id, now);
    return { isIntern: true, shift: null };
  }
  return { isIntern: true, shift: { id: shift.id, name: shift.name, startedAt: shift.startedAt.toISOString(), activeSec, reported } };
}

/** Clocks in under `name`. With a shift already open (another tab or device) that one stands. */
export async function clockIn(userId: string, name: InternName): Promise<void> {
  try {
    await prisma.internShift.create({ data: { userId, name, openKey: userId } });
  } catch (err) {
    if (!isUniqueClash(err)) throw err;
  }
}
