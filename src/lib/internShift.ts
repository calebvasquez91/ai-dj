/**
 * The intern clock's rules, as pure functions so they can be tested. An intern picks their name to clock in, has to have the app open on
 * screen for at least 30 minutes, and has to report what they found (something to fix, something to improve, or no issues) to clock out.
 * The server (lib/internShiftServer.ts) keeps the time; the browser only shows it.
 */

/** The names in the clock-in menu. To add or remove an intern, edit this list. */
export const INTERN_NAMES = ["Mika", "Katherine", "Jannah", "Marium", "Aminah", "Jordan", "Xavier"] as const;
export type InternName = (typeof INTERN_NAMES)[number];

export function isInternName(value: unknown): value is InternName {
  return typeof value === "string" && (INTERN_NAMES as readonly string[]).includes(value);
}

export const SHIFT_MIN_MINUTES = 30;
export const SHIFT_MIN_SEC = SHIFT_MIN_MINUTES * 60;

/** How often an open, visible app says so while clocked in. */
export const BEAT_MS = 30_000;
/** How far past the server's last word the countdown runs by itself. */
export const MAX_SHOWN_AHEAD_SEC = 45;
/** The most one heartbeat can add: enough to catch up after a few minutes offline. */
export const MAX_BEAT_CREDIT_SEC = 300;

/**
 * Seconds to credit for a heartbeat: what the browser says the app was on screen since its last one, but never more than has really passed
 * since the server last heard, so two tabs (or a made-up number) can't run the clock faster than time.
 */
export function beatCredit(lastBeatAt: Date, now: Date, onScreenSec: unknown): number {
  if (typeof onScreenSec !== "number" || !Number.isFinite(onScreenSec)) return 0;
  const passed = Math.round((now.getTime() - lastBeatAt.getTime()) / 1000);
  return Math.max(0, Math.min(Math.floor(onScreenSec), passed, MAX_BEAT_CREDIT_SEC));
}

/** A longer silence than this between two updates while "visible" is a sleeping device, not a person using the app. */
const MAX_STRETCH_MS = 60_000;

/** Adds up how long the app has been on screen since the server was last told, across being hidden and shown and across failed heartbeats. */
export class ScreenTime {
  private pendingMs = 0;
  /** When the current stretch on screen was last added up; null while hidden. */
  private since: number | null = null;

  reset(now: number, visible: boolean): void {
    this.pendingMs = 0;
    this.since = visible ? now : null;
  }

  /** Adds the stretch since the last call, notes whether the app is on screen from here on, and returns the whole seconds not yet sent. */
  update(now: number, visible: boolean): number {
    if (this.since !== null) this.pendingMs += Math.min(MAX_STRETCH_MS, Math.max(0, now - this.since));
    this.since = visible ? now : null;
    return Math.floor(this.pendingMs / 1000);
  }

  /** The server has these. */
  sent(seconds: number): void {
    this.pendingMs = Math.max(0, this.pendingMs - seconds * 1000);
  }
}

/** What an intern can say they found. */
export const FINDINGS = ["issue", "improvement", "none"] as const;
export type Finding = (typeof FINDINGS)[number];
export const FINDING_LABELS: Record<Finding, string> = { issue: "Needs fixing", improvement: "Could be better", none: "No issues found" };

export function isFinding(value: unknown): value is Finding {
  return typeof value === "string" && (FINDINGS as readonly string[]).includes(value);
}

/** The finding a shift is remembered by when it had several reports: the one that most needs attention. */
export function mainFinding(a: string | null, b: Finding): Finding {
  return isFinding(a) && FINDINGS.indexOf(a) < FINDINGS.indexOf(b) ? a : b;
}

/** The shortest comment that counts as a report: enough to say something, not enough to be a chore. */
export const REPORT_MIN_CHARS = 15;

/** Why a report isn't complete yet, or null when it is. */
export function reportProblem(finding: unknown, comment: string): string | null {
  if (!isFinding(finding)) return "Choose what you found: needs fixing, could be better, or no issues.";
  if (comment.trim().length < REPORT_MIN_CHARS) {
    return finding === "none" ? "Say in a few words what you checked." : "Describe what you found in a few words.";
  }
  return null;
}

export interface ShiftView {
  id: string;
  name: string;
  /** ISO time. */
  startedAt: string;
  activeSec: number;
  /** Whether a report was already sent during this shift. */
  reported: boolean;
}
export interface ClockState {
  isIntern: boolean;
  shift: ShiftView | null;
}
export const NO_CLOCK: ClockState = { isIntern: false, shift: null };

export const timeServed = (activeSec: number) => activeSec >= SHIFT_MIN_SEC;

/** True when the minimum is done and the report is still owed: the feedback form opens and stays until it is sent. */
export function reportIsDue(shift: Pick<ShiftView, "activeSec" | "reported"> | null): boolean {
  return shift !== null && timeServed(shift.activeSec) && !shift.reported;
}

/** "12:05" left of the minimum, never below "0:00". */
export function timeLeft(activeSec: number): string {
  const left = Math.max(0, SHIFT_MIN_SEC - Math.floor(activeSec));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}
