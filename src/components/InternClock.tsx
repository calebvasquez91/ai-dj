"use client";

import { useEffect, useId, useRef, useState } from "react";
import { AnchoredMenu } from "@/components/AnchoredMenu";
import { ChevronDownIcon } from "@/components/Icons";
import { useFeedbackUi } from "@/lib/feedbackUi";
import { secondsNow, useInternClock } from "@/lib/internClock";
import { BEAT_MS, INTERN_NAMES, SHIFT_MIN_MINUTES, reportIsDue, timeLeft, timeServed, type InternName } from "@/lib/internShift";

/**
 * Mounted once in the app shell. Asks whether this account is an intern's and, while they are clocked in, tells the server how long the app
 * has been open on screen: every 30 seconds, and as it is hidden or shown. When the 30 minutes are done and no report has been sent, it brings the feedback form up.
 */
export function InternClockHost() {
  const load = useInternClock((s) => s.load);
  const beat = useInternClock((s) => s.beat);
  const shift = useInternClock((s) => s.shift);
  const shiftId = shift?.id ?? null;
  const due = reportIsDue(shift);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!shiftId) return;
    const send = () => void beat();
    send();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") send();
    }, BEAT_MS);
    document.addEventListener("visibilitychange", send);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", send);
    };
  }, [shiftId, beat]);

  useEffect(() => {
    if (due) useFeedbackUi.getState().openFeedback("shift");
  }, [due]);

  return null;
}

/** "12:05" of the minimum still to do, ticking; "0:00" once it is done. */
function TimeLeft() {
  const activeSec = useInternClock((s) => s.shift?.activeSec ?? 0);
  const syncedAt = useInternClock((s) => s.syncedAt);
  const [now, setNow] = useState(syncedAt);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="tabular-nums">{timeLeft(secondsNow(activeSec, syncedAt, now))}</span>;
}

/** The name menu, in the style of an iPhone pop-up menu: a rounded, blurred card of rows split by hairlines. */
function NameMenu({ anchorRef, onPick, onClose }: { anchorRef: React.RefObject<HTMLElement | null>; onPick: (name: InternName) => void; onClose: () => void }) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The menu is placed on screen in its first frame and can't take focus before that.
    const frame = requestAnimationFrame(() => listRef.current?.querySelector("button")?.focus());
    const anchor = anchorRef.current;
    return () => {
      cancelAnimationFrame(frame);
      anchor?.focus();
    };
  }, [anchorRef]);

  function onKeyDown(e: React.KeyboardEvent) {
    const items = Array.from(listRef.current?.querySelectorAll("button") ?? []);
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Tab") onClose();
    const next = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
    if (e.key !== "Tab" && next === null) return;
    e.preventDefault();
    if (next !== null) items[(next + items.length) % items.length]?.focus();
  }

  return (
    <AnchoredMenu anchorRef={anchorRef} onClose={onClose} width={250} className="!rounded-[14px] !bg-surface/85 backdrop-blur-2xl border border-border/10">
      <div ref={listRef} role="menu" aria-label="Your name" data-intern-menu onKeyDown={onKeyDown} className="flex flex-col divide-y divide-border/10">
        {INTERN_NAMES.map((name) => (
          <button
            key={name}
            type="button"
            role="menuitem"
            onClick={() => onPick(name)}
            className="min-h-11 px-4 text-left text-[17px] outline-none hover:bg-surface-hover focus-visible:bg-surface-hover active:bg-surface-hover"
          >
            {name}
          </button>
        ))}
      </div>
    </AnchoredMenu>
  );
}

/**
 * The clock in/out switch and name menu, shown in Settings and at the top of Send feedback, only to accounts the admin has marked as interns'.
 * Turning it on asks for a name; turning it off works once the 30 minutes are done and a report is in.
 */
export function InternClock() {
  const isIntern = useInternClock((s) => s.isIntern);
  const shift = useInternClock((s) => s.shift);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [early, setEarly] = useState(false);
  const nameRef = useRef<HTMLButtonElement>(null);
  const labelId = useId();
  if (!isIntern) return null;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function pick(name: InternName) {
    setPicking(false);
    setEarly(false);
    void run(() => useInternClock.getState().clockIn(name));
  }

  function toggle() {
    if (!shift) return setPicking(true);
    if (!timeServed(shift.activeSec)) return setEarly(true);
    if (!shift.reported) return useFeedbackUi.getState().openFeedback("shift");
    void run(() => useInternClock.getState().clockOut());
  }

  return (
    <div className="flex shrink-0 flex-col overflow-hidden rounded-[14px] bg-surface-raised divide-y divide-border/10">
      <div className="flex min-h-12 items-center justify-between gap-3 px-4 py-2">
        <span id={labelId} className="text-sm font-semibold">
          {shift ? "Clocked in" : "Clock in"}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={shift !== null}
          aria-labelledby={labelId}
          onClick={toggle}
          disabled={busy}
          className={`touch-compact relative h-[31px] w-[51px] shrink-0 rounded-full transition-colors duration-200 disabled:opacity-60 ${shift ? "bg-[#34c759]" : "bg-foreground/20"}`}
        >
          <span aria-hidden="true" className={`absolute left-[2px] top-[2px] h-[27px] w-[27px] rounded-full bg-white shadow-md transition-transform duration-200 ${shift ? "translate-x-5" : ""}`} />
        </button>
      </div>
      <div className="flex min-h-12 items-center justify-between gap-3 px-4 py-2 text-sm">
        <span>Intern</span>
        {shift ? (
          <span className="text-muted">{shift.name}</span>
        ) : (
          <button ref={nameRef} type="button" onClick={() => setPicking((v) => !v)} disabled={busy} aria-haspopup="menu" aria-expanded={picking} className="flex items-center gap-1 rounded-md text-accent">
            Choose your name
            <ChevronDownIcon size={16} />
          </button>
        )}
      </div>
      <p className="px-4 py-2.5 text-xs text-muted">
        {!shift ? (
          `Spend at least ${SHIFT_MIN_MINUTES} minutes going through the app, then report what needs fixing or improving.`
        ) : reportIsDue(shift) ? (
          `Your ${SHIFT_MIN_MINUTES} minutes are done. Sending your feedback clocks you out.`
        ) : shift.reported ? (
          <>
            Report sent. You&apos;ll be clocked out by yourself in <TimeLeft />.
          </>
        ) : (
          <>
            <TimeLeft /> to go. The time counts while the app is open on your screen, then your feedback is needed to clock out.
          </>
        )}
      </p>
      {early && shift && (
        <p role="status" className="px-4 py-2.5 text-xs text-accent-pink">
          You can clock out after {SHIFT_MIN_MINUTES} minutes in the app.
        </p>
      )}
      {error && (
        <p role="alert" className="px-4 py-2.5 text-xs text-red-400">
          {error}
        </p>
      )}
      {picking && !shift && <NameMenu anchorRef={nameRef} onPick={pick} onClose={() => setPicking(false)} />}
    </div>
  );
}

/** The Settings section around the switch; nothing at all for an account that isn't an intern's. */
export function InternClockSettingsSection() {
  const isIntern = useInternClock((s) => s.isIntern);
  if (!isIntern) return null;
  return (
    <section className="flex flex-col gap-2" aria-labelledby="intern-clock-heading">
      <h2 id="intern-clock-heading" className="text-sm font-semibold text-muted">
        Intern clock
      </h2>
      <InternClock />
    </section>
  );
}
