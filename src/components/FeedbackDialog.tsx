"use client";

import { useEffect, useId, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { StarIcon } from "@/components/Icons";
import { InternClock } from "@/components/InternClock";
import { FEEDBACK_MAX_COMMENT, FEEDBACK_MAX_RATING, RATING_LABELS } from "@/lib/feedback";
import { MAX_FEEDBACK_IMAGES } from "@/lib/feedbackImages";
import { cycleFocus } from "@/lib/focusTrap";
import { clockedInAs, useInternClock } from "@/lib/internClock";
import { FINDINGS, FINDING_LABELS, SHIFT_MIN_MINUTES, reportIsDue, reportProblem, type Finding } from "@/lib/internShift";
import { shrinkImage } from "@/lib/shrinkImage";

type Status = "idle" | "sending" | "sent";

/** How long to wait for the server before telling the person it is taking too long. */
const SEND_TIMEOUT_MS = 15_000;
/** The same with screenshots to upload, over a phone connection. */
const SEND_IMAGES_TIMEOUT_MS = 60_000;
/** What can take focus inside the pop-up: buttons that aren't disabled or skipped by the star group's roving tab stop, and the comment box. */
const FOCUSABLE = 'button:not(:disabled):not([tabindex="-1"]), textarea:not(:disabled)';

/**
 * The feedback pop-up: a 1-5 star rating and an optional comment ("is there anything you'd like us to fix?"), sent to
 * POST /api/feedback, which tells the developer. Screenshots can be added or pasted. For an intern who is clocked in it is their report: it asks
 * what they found, needs a comment, and once their 30 minutes are done it can't be closed until it is sent.
 * `onDismiss` = closed without sending; `onSent` = it went through.
 */
export function FeedbackDialog({
  onDismiss,
  onSent,
  onClose,
  returnFocusTo = null,
}: {
  onDismiss: () => void;
  onSent: () => void;
  onClose: () => void;
  /** Where focus goes on close when the control that opened the pop-up won't still be on screen (the phone's account menu). */
  returnFocusTo?: HTMLElement | null;
}) {
  const pathname = usePathname();
  const titleId = useId();
  const commentId = useId();
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [comment, setComment] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const [images, setImages] = useState<string[]>([]);
  const [finding, setFinding] = useState<Finding | null>(null);
  const [adding, setAdding] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const shift = useInternClock((s) => s.shift);
  const locked = reportIsDue(shift);
  const problem = shift ? reportProblem(finding, comment) : null;
  // Someone may have clocked in on another device since this page loaded, and then the form has to ask what they found.
  const loadClock = useInternClock((s) => s.load);
  useEffect(() => {
    void loadClock();
  }, [loadClock]);
  /** What was sent was an intern's report. */
  const [sentReport, setSentReport] = useState(false);
  const starRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const dialogRef = useRef<HTMLDivElement>(null);

  // Focus moves into the pop-up when it opens and goes back when it closes: to the control it was told about, or else to
  // whatever had focus when the pop-up opened (when that is still on screen). The target is read once, as it opens.
  const returnFocusRef = useRef(returnFocusTo);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const target = returnFocusRef.current;
    dialogRef.current?.focus();
    return () => {
      if (target && document.contains(target)) target.focus();
      else if (before && before !== document.body && document.contains(before)) before.focus();
    };
  }, []);

  // Locking takes the Close button away, and focus with it if it was there: bring it back in, or Tab would go on in the page behind.
  useEffect(() => {
    if (locked && !dialogRef.current?.contains(document.activeElement)) dialogRef.current?.focus();
  }, [locked]);

  // Tab and Shift+Tab stay inside the pop-up (it is modal: the page behind it is not reachable).
  function onDialogKeyDown(e: React.KeyboardEvent) {
    if (e.key !== "Tab" || !dialogRef.current) return;
    const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    const next = cycleFocus(items, document.activeElement, e.shiftKey);
    if (next) {
      e.preventDefault();
      next.focus();
    }
  }

  // Escape closes it, as "maybe later" before it was sent and as a plain close after.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (document.querySelector("[data-intern-menu]")) return; // it closes the name menu instead
      if (status === "sent") onClose();
      else if (status === "idle" && !locked) onDismiss();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [status, locked, onClose, onDismiss]);

  const shown = hover || rating;

  function onStarKeyDown(e: React.KeyboardEvent, value: number) {
    let next = value;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = Math.min(FEEDBACK_MAX_RATING, value + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = Math.max(1, value - 1);
    else if (e.key === "Home") next = 1;
    else if (e.key === "End") next = FEEDBACK_MAX_RATING;
    else return;
    e.preventDefault();
    setRating(next);
    starRefs.current[next - 1]?.focus();
  }

  async function addImages(files: File[]) {
    const pictures = files.slice(0, MAX_FEEDBACK_IMAGES - images.length);
    if (pictures.length === 0) return;
    setAdding(true);
    setError(files.length > pictures.length ? `Only ${MAX_FEEDBACK_IMAGES} screenshots fit, so the rest were left out.` : null);
    try {
      for (const file of pictures) {
        const url = await shrinkImage(file);
        setImages((list) => [...list, url].slice(0, MAX_FEEDBACK_IMAGES));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "That picture couldn't be added.");
    } finally {
      setAdding(false);
    }
  }

  function onPaste(e: React.ClipboardEvent) {
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
    if (files.length === 0 || status !== "idle" || adding) return;
    e.preventDefault();
    void addImages(files);
  }

  async function send() {
    if (rating < 1 || status !== "idle" || adding || problem) return;
    setStatus("sending");
    setError(null);
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rating, comment, page: pathname, intern: shift?.name ?? clockedInAs(), ...(images.length > 0 ? { images } : {}), ...(shift ? { finding } : {}) }),
        signal: AbortSignal.timeout(images.length > 0 ? SEND_IMAGES_TIMEOUT_MS : SEND_TIMEOUT_MS),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error || "Couldn't send your feedback. Please try again.");
      }
      setSentReport(shift !== null);
      setStatus("sent");
      onSent();
    } catch (err) {
      setStatus("idle");
      void loadClock(); // refused because of a shift this page didn't know about? Then the form now asks for the rest
      if (err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError")) {
        setError("That's taking longer than expected. Please try again in a moment.");
      } else {
        setError(err instanceof Error ? err.message : "Couldn't send your feedback. Please try again.");
      }
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4"
      onClick={() => (status === "sent" ? onClose() : status === "idle" && !locked ? onDismiss() : undefined)}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onDialogKeyDown}
        onPaste={onPaste}
        className="bg-surface shadow-elevate-lg rounded-2xl p-6 max-w-md w-full max-h-[calc(100dvh-2rem)] overflow-y-auto flex flex-col gap-4 outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {status === "sent" ? (
          <>
            <h2 id={titleId} className="text-lg heading">
              Thank you!
            </h2>
            <p className="text-sm text-muted" role="status">
              Your feedback went straight to the developer. It really helps.
              {sentReport && (shift ? ` You're still clocked in, until your ${SHIFT_MIN_MINUTES} minutes are up.` : " You're clocked out.")}
            </p>
            <button type="button" onClick={onClose} className="btn self-end">
              Close
            </button>
          </>
        ) : (
          <>
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <h2 id={titleId} className="text-lg heading">
                  How are you liking Que DJ?
                </h2>
                <p className="text-sm text-muted">{locked ? `Your ${SHIFT_MIN_MINUTES} minutes are up. Send your report to clock out.` : "Tap a star to rate it."}</p>
              </div>
              {!locked && (
                <button type="button" onClick={onDismiss} className="btn-icon text-muted hover:text-foreground" title="Close" aria-label="Close">
                  ✕
                </button>
              )}
            </div>

            <InternClock />

            <div className="flex flex-col items-center gap-1">
              <div role="radiogroup" aria-label="Rating out of 5 stars" className="flex gap-1" onMouseLeave={() => setHover(0)}>
                {Array.from({ length: FEEDBACK_MAX_RATING }, (_, i) => i + 1).map((value) => (
                  <button
                    key={value}
                    ref={(el) => {
                      starRefs.current[value - 1] = el;
                    }}
                    type="button"
                    role="radio"
                    aria-checked={rating === value}
                    aria-label={`${value} star${value === 1 ? "" : "s"}`}
                    tabIndex={rating === value || (rating === 0 && value === 1) ? 0 : -1}
                    onClick={() => setRating(value)}
                    onMouseEnter={() => setHover(value)}
                    onKeyDown={(e) => onStarKeyDown(e, value)}
                    className={`p-1 rounded-md transition-transform hover:scale-110 ${value <= shown ? "text-accent-pink" : "text-muted"}`}
                  >
                    <StarIcon size={34} filled={value <= shown} />
                  </button>
                ))}
              </div>
              <span className="text-xs text-muted h-4" aria-live="polite">
                {RATING_LABELS[shown]}
              </span>
            </div>

            {shift && (
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1.5 text-sm">What did you find?</legend>
                <div className="flex flex-col gap-2 sm:grid sm:grid-cols-3">
                  {FINDINGS.map((f) => (
                    <button key={f} type="button" aria-pressed={finding === f} data-active={finding === f} onClick={() => setFinding(f)} className="btn-outline !px-2 !py-2 text-xs whitespace-nowrap">
                      {FINDING_LABELS[f]}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}

            <div className="flex flex-col gap-1.5">
              <label htmlFor={commentId} className="text-sm">
                {shift ? (
                  finding === "none" ? "What did you check?" : "What needs fixing or improving, and where?"
                ) : (
                  <>
                    Is there anything you&apos;d like us to fix or improve? <span className="text-muted">(optional)</span>
                  </>
                )}
              </label>
              <textarea
                id={commentId}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                maxLength={FEEDBACK_MAX_COMMENT}
                rows={4}
                placeholder="Bugs, ideas, anything that bugged you…"
                className="w-full rounded-xl bg-surface-raised border border-border-subtle px-3 py-2 text-sm outline-none focus:border-accent-purple resize-y"
              />
              <span className="text-[11px] text-muted self-end">
                {comment.length}/{FEEDBACK_MAX_COMMENT}
              </span>
            </div>

            <div className="flex flex-col gap-2">
              {images.length > 0 && (
                <ul className="flex flex-wrap gap-2">
                  {images.map((src, i) => (
                    <li key={src} className="relative">
                      {/* eslint-disable-next-line @next/next/no-img-element -- a picture still in memory: there is nothing for next/image to fetch */}
                      <img src={src} alt={`Screenshot ${i + 1}`} className="h-20 w-20 rounded-lg border border-border-subtle object-cover" />
                      <button
                        type="button"
                        onClick={() => setImages((list) => list.filter((_, at) => at !== i))}
                        disabled={status === "sending"}
                        aria-label={`Remove screenshot ${i + 1}`}
                        className="touch-compact absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/75 text-xs text-white"
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  void addImages(Array.from(e.target.files ?? []));
                  e.target.value = ""; // so the same file can be picked again after removing it
                }}
              />
              {images.length < MAX_FEEDBACK_IMAGES && (
                <button type="button" onClick={() => fileRef.current?.click()} disabled={adding || status === "sending"} className="btn-outline self-start text-xs">
                  {adding ? "Adding…" : "Add screenshots"}
                </button>
              )}
              <p className="text-[11px] text-muted">Up to {MAX_FEEDBACK_IMAGES}. Leave out anything private: they go to the developer.</p>
            </div>

            {error && (
              <p className="text-sm text-red-400" role="alert">
                {error}
              </p>
            )}

            <div className="flex items-center justify-end gap-2">
              {shift && problem && rating > 0 && <p className="mr-auto text-xs text-muted">{problem}</p>}
              {!locked && (
                <button type="button" onClick={onDismiss} disabled={status === "sending"} className="btn-outline">
                  Maybe later
                </button>
              )}
              <button type="button" onClick={send} disabled={rating < 1 || adding || problem !== null || status === "sending"} className="btn">
                {status === "sending" ? "Sending…" : "Send feedback"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
