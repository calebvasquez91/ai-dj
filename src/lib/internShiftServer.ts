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

const hasReport = async (shiftId: string) => (await prisma.feedbackDetail.count({ where: { shiftId, finding: { not: null } } })) > 0;

/** Closes the shift if it is still open. Safe to call twice. */
export async function closeShift(id: string, now = new Date()): Promise<void> {
  await prisma.internShift.updateMany({ where: { id, openKey: { not: null } }, data: { openKey: null, endedAt: now } });
}

/**
 * Where the account's clock stands. With `beat`, the app is open on screen right now, so the time since the last beat is credited first. A
 * shift with its 30 minutes served and its report in is closed here.
 */
export async function loadClock(userId: string, { beat = false, now = new Date() }: { beat?: boolean; now?: Date } = {}): Promise<ClockState> {
  if (!(await isInternAccount(userId))) return NO_CLOCK;
  const shift = await openShift(userId);
  if (!shift) return { isIntern: true, shift: null };
  let activeSec = shift.activeSec;
  if (beat) {
    const credit = beatCredit(shift.lastBeatAt, now);
    // Only if no other beat got in first (a second tab): the same seconds must not count twice.
    const { count } = await prisma.internShift.updateMany({
      where: { id: shift.id, openKey: { not: null }, lastBeatAt: shift.lastBeatAt },
      data: { activeSec: { increment: credit }, lastBeatAt: now },
    });
    if (count > 0) activeSec += credit;
  }
  const reported = await hasReport(shift.id);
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
