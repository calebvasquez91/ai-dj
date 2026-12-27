// Server-only. The intern clock's reads and writes (rules in lib/internShift.ts). Until prisma/intern-feedback.sql has been run nobody is an intern.
import { prisma } from "@/lib/prisma";
import { NO_CLOCK, beatCredit, timeServed, type Beat, type ClockState, type InternName } from "@/lib/internShift";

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

/** Several interns can share one account, so an open shift belongs to an account and a name: its openKey. */
const openKey = (userId: string, name: InternName) => `${userId}:${name}`;

/** The open shift under `name` on this account. No name (this device hasn't clocked in): none. */
export const openShift = async (userId: string, name: InternName | null) => (name ? prisma.internShift.findUnique({ where: { openKey: openKey(userId, name) } }) : null);

/** Closes the shift if it is still open. Safe to call twice. */
export async function closeShift(id: string, now = new Date()): Promise<void> {
  await prisma.internShift.updateMany({ where: { id, openKey: { not: null } }, data: { openKey: null, endedAt: now } });
}

/** The clock of a device nobody is clocked in on, with who is on the clock elsewhere so the name menu can say so. */
async function offClock(userId: string): Promise<ClockState> {
  const open = await prisma.internShift.findMany({ where: { userId, openKey: { not: null } }, select: { name: true } });
  return { isIntern: true, shift: null, onClock: open.map((s) => s.name) };
}

/**
 * Where the clock of the intern called `name` stands (null: nobody is clocked in on the asking device). With `beat` (null: one that made no sense) its time is credited first. A
 * shift with its 30 minutes served and its report in is closed here.
 */
export async function loadClock(userId: string, name: InternName | null, { beat, now = new Date() }: { beat?: Beat | null; now?: Date } = {}): Promise<ClockState> {
  if (!(await isInternAccount(userId))) return NO_CLOCK;
  let shift = await openShift(userId, name);
  // Written only if no other beat got in first (a second tab, or two close together): then it is worked out again from what that one left.
  for (let tries = 0; shift && beat !== undefined && tries < 3; tries++) {
    const { credit, totals } = beatCredit(shift, now, beat);
    const lastBeatAt = now > shift.lastBeatAt ? now : shift.lastBeatAt;
    const { count } = await prisma.internShift.updateMany({
      where: { id: shift.id, openKey: { not: null }, lastBeatAt: shift.lastBeatAt },
      data: { activeSec: { increment: credit }, lastBeatAt, totalsJson: JSON.stringify(totals) },
    });
    if (count > 0) {
      shift = { ...shift, activeSec: shift.activeSec + credit };
      break;
    }
    shift = await openShift(userId, name);
  }
  if (!shift) return offClock(userId);
  const { activeSec } = shift;
  const reported = shift.finding !== null;
  if (reported && timeServed(activeSec)) {
    await closeShift(shift.id, now);
    return offClock(userId);
  }
  return { isIntern: true, onClock: [], shift: { id: shift.id, name: shift.name, startedAt: shift.startedAt.toISOString(), activeSec, reported } };
}

/** Clocks in under `name`. False when a shift is already open under that name (another tab or device): that one stands, and only its owner should carry on with it. */
export async function clockIn(userId: string, name: InternName): Promise<boolean> {
  try {
    await prisma.internShift.create({ data: { userId, name, openKey: openKey(userId, name) } });
    return true;
  } catch (err) {
    if (!isUniqueClash(err)) throw err;
    return false;
  }
}
