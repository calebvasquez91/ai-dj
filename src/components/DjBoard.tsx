"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { useDjBoard } from "@/lib/djBoardStore";
import { PAD_COUNT, recordLabel } from "@/lib/djBoardPads";
import { getEligibleFX, isHalloweenFx } from "@/lib/fxAffinity";
import { formatTime } from "@/lib/format";
import { CloseIcon } from "@/components/Icons";
import { Turntable } from "@/components/Turntable";
import type { FxCategory, FxSound } from "@/types/music";

const CATEGORY_FILTERS: { value: FxCategory | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "effect", label: "Effects" },
  { value: "transition", label: "Transitions" },
  { value: "loop", label: "Loops" },
  { value: "background", label: "Background" },
  { value: "vocal", label: "Vocal" },
];
const CATEGORY_LABEL = Object.fromEntries(CATEGORY_FILTERS.map((c) => [c.value, c.label])) as Record<string, string>;

/** How far a pointer must move (px) before a press turns into a drag. */
const DRAG_START_PX = 6;
/** A finger that moves this far before the long press is scrolling the list, not dragging a sound. */
const SCROLL_CANCEL_PX = 10;
/** How long a finger holds a list row before the row is picked up (so a swipe still scrolls the list). */
const LONG_PRESS_MS = 250;

type DragSource = { kind: "row"; fxId: string } | { kind: "pad"; pad: number; fxId: string };
interface DragState {
  source: DragSource;
  label: string;
  x: number;
  y: number;
  /** The pad under the pointer, or null. */
  over: number | null;
  /** Whether the turntable disc is under the pointer. */
  overDisc: boolean;
}

/** The pad under a screen point, or null. */
function padAt(x: number, y: number): number | null {
  const el = document.elementFromPoint(x, y)?.closest("[data-pad-index]");
  if (!el) return null;
  const n = Number(el.getAttribute("data-pad-index"));
  return Number.isInteger(n) ? n : null;
}

/** Whether the turntable disc is under a screen point. */
function discAt(x: number, y: number): boolean {
  return document.elementFromPoint(x, y)?.closest("[data-turntable]") != null;
}

interface DragCallbacks {
  /** The drag picked up, moved or dropped (null). */
  onDrag: (state: DragState | null) => void;
  /** A tap on a list row (not a drag): the sound to preview. */
  onTap: (fxId: string) => void;
}

/**
 * One pointer gesture at a time (a press that turns into a drag), tracked on the window so it carries on over the whole screen. Made once per board, so its listeners are the same
 * functions when they are added and removed. A press that never moves is a tap; a mouse or pen press that moves DRAG_START_PX is a drag; a finger holding a list row for LONG_PRESS_MS
 * picks it up, and a finger that moves first is scrolling the list.
 */
function createDragController({ onDrag, onTap }: DragCallbacks) {
  let g: { source: DragSource; label: string; startX: number; startY: number; pointerType: string; timer: ReturnType<typeof setTimeout> | null; active: boolean } | null = null;
  let current: DragState | null = null;
  /** While a sound is carried the page must not scroll under the finger. Attached in the same breath as the pick-up (not after a render), so a finger that moves at once cannot start a scroll. */
  const blockScroll = (e: TouchEvent) => e.preventDefault();

  const emit = (next: DragState | null) => {
    current = next;
    onDrag(next);
  };

  function begin(x: number, y: number) {
    if (!g || g.active) return;
    g.active = true;
    window.addEventListener("touchmove", blockScroll, { passive: false });
    if (g.source.kind === "pad") useDjBoard.getState().stopPad(g.source.pad); // a pad picked up stops sounding
    emit({ source: g.source, label: g.label, x, y, over: padAt(x, y), overDisc: discAt(x, y) });
  }

  function move(e: PointerEvent) {
    if (!g) return;
    if (g.active && current) {
      emit({ ...current, x: e.clientX, y: e.clientY, over: padAt(e.clientX, e.clientY), overDisc: discAt(e.clientX, e.clientY) });
      return;
    }
    const moved = Math.hypot(e.clientX - g.startX, e.clientY - g.startY);
    if (g.pointerType === "touch" && g.source.kind === "row") {
      if (moved > SCROLL_CANCEL_PX) finish(); // the finger is scrolling the list
      return;
    }
    if (moved > DRAG_START_PX) begin(e.clientX, e.clientY);
  }

  function up(e: PointerEvent) {
    const gesture = g;
    const dragged = current;
    finish();
    if (!gesture) return;
    if (!gesture.active || !dragged) {
      if (gesture.source.kind === "row") onTap(gesture.source.fxId);
      return;
    }
    const over = padAt(e.clientX, e.clientY);
    const board = useDjBoard.getState();
    if (gesture.source.kind === "row") {
      if (over != null) board.assign(over, gesture.source.fxId);
      else if (discAt(e.clientX, e.clientY)) board.setRecord(gesture.source.fxId); // a sound dropped on the disc goes on the platter
    } else if (over == null) {
      if (discAt(e.clientX, e.clientY)) board.setRecord(gesture.source.fxId); // a pad dropped on the disc: its sound goes on the platter (the pad keeps it)
      else board.clear(gesture.source.pad); // dragged off the pads: take the sound off
    } else if (over !== gesture.source.pad) board.swap(gesture.source.pad, over);
    emit(null);
  }

  function cancel() {
    const wasDragging = current != null;
    finish();
    if (wasDragging) emit(null);
  }

  /** Ends the gesture and removes the window listeners (without dropping anything). */
  function finish() {
    if (g?.timer) clearTimeout(g.timer);
    g = null;
    window.removeEventListener("touchmove", blockScroll);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
  }

  return {
    start(e: React.PointerEvent, source: DragSource, label: string) {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      finish();
      const gesture = { source, label, startX: e.clientX, startY: e.clientY, pointerType: e.pointerType, timer: null as ReturnType<typeof setTimeout> | null, active: false };
      g = gesture;
      if (e.pointerType === "touch" && source.kind === "row") {
        const x = e.clientX;
        const y = e.clientY;
        gesture.timer = setTimeout(() => begin(x, y), LONG_PRESS_MS);
      }
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
    },
    cancel,
    isDragging: () => current != null,
  };
}

/**
 * The DJ board: a bank of pads you play by hand, opened by the FX button. Drag a sound from the list onto a pad; press a pad to play its sound, and press it again and again
 * to stutter it (every press starts it over, it is not a start/stop switch). Hold a pad and drag it onto another pad to swap them, or off the pads to take its sound off.
 * The sounds are the FX library's own, filtered by getEligibleFX like everywhere else (Halloween sounds only while Spooky Music plays). The pads play through the deck engine's
 * master graph (DualDeckStage + lib/padPlayer.ts), on top of whatever the Auto DJ is doing; nothing here switches the Auto DJ's own FX or scratches off.
 */
export function DjBoard() {
  const open = useDjBoard((s) => s.open);
  const close = useDjBoard((s) => s.close);
  const pads = useDjBoard((s) => s.pads);
  const record = useDjBoard((s) => s.record);
  const recordInUse = useDjBoard((s) => s.recordInUse);
  const recordStatus = useDjBoard((s) => s.recordStatus);
  const fxLibrary = useStore((s) => s.fxLibrary);
  const fxLibraryLoaded = useStore((s) => s.fxLibraryLoaded);
  const spooky = useStore((s) => s.activePlaylistTheme === "spooky");

  const [category, setCategory] = useState<FxCategory | "all">("all");
  const [query, setQuery] = useState("");
  const [drag, setDrag] = useState<DragState | null>(null);
  const [pressed, setPressed] = useState<number | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  /** When a pad was last played from the keyboard, so the click some browsers send after it is not a second press. */
  const lastKeyAt = useRef(0);

  // The saved pads are read once the page is up, and dropped when their sound has left the library.
  useEffect(() => useDjBoard.getState().load(), []);
  useEffect(() => {
    if (fxLibraryLoaded && fxLibrary.length > 0) useDjBoard.getState().prune(new Set(fxLibrary.map((f) => f.id))); // an empty library is a failed load, not an empty one
  }, [fxLibraryLoaded, fxLibrary]);

  const byId = useMemo(() => new Map(fxLibrary.map((f) => [f.id, f])), [fxLibrary]);
  const eligible = useMemo(() => getEligibleFX(fxLibrary, spooky), [fxLibrary, spooky]);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return eligible
      .filter((f) => (category === "all" || f.category === category) && (!q || f.name.toLowerCase().includes(q) || f.tags.some((t) => t.toLowerCase().includes(q))))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [eligible, category, query]);

  // ---- Dragging (see createDragController). A tap on a list row plays it once, to hear it before putting it on a pad.
  const controller = useMemo(
    () =>
      createDragController({
        onDrag: setDrag,
        onTap: (fxId) => {
          useDjBoard.getState().previewFx(fxId);
          setPreviewing(fxId);
          setTimeout(() => setPreviewing((p) => (p === fxId ? null : p)), 600);
        },
      }),
    []
  );
  useEffect(() => () => controller.cancel(), [controller]);

  // Escape closes the board, or drops a sound being carried.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (controller.isDragging()) controller.cancel();
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close, controller]);

  if (!open) return null;

  const padLabel = (fxId: string | null): { name: string | null; usable: boolean; fx: FxSound | undefined } => {
    if (!fxId) return { name: null, usable: false, fx: undefined };
    const fx = byId.get(fxId);
    if (!fx) return { name: fxLibraryLoaded ? null : "Loading…", usable: false, fx };
    return { name: fx.name, usable: isHalloweenFx(fx) === spooky, fx };
  };

  return (
    <>
      <div className="fixed inset-x-0 top-0 bottom-[var(--dock-h)] z-[55] bg-black/50" onClick={close} aria-hidden="true" />
      <section
        aria-label="DJ board"
        className="fixed left-[max(1rem,env(safe-area-inset-left))] right-[max(1rem,env(safe-area-inset-right))] bottom-[calc(var(--chrome-bottom)+0.5rem)] z-[60] mx-auto flex max-h-[calc(100dvh-var(--chrome-bottom)-4rem)] max-w-3xl flex-col gap-3 overflow-y-auto rounded-card bg-surface p-4 shadow-elevate-lg"
        data-no-swipe=""
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm heading">DJ board</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => useDjBoard.getState().stopPad(null)}
              className="btn-outline !text-xs"
              title="Stop every sound the board is playing"
            >
              Stop sounds
            </button>
            <button type="button" onClick={close} className="btn-icon text-accent-purple hover:text-accent-pink" title="Close (Esc)" aria-label="Close the DJ board">
              <CloseIcon />
            </button>
          </div>
        </div>
        <p className="-mt-1 text-xs text-muted">
          Drag a sound from the list onto a pad. Press a pad to play it, and press it again and again to stutter it. Hold a pad and drag it onto another pad to swap them, or off the pads to take it off.
        </p>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" role="group" aria-label="Pads">
          {Array.from({ length: PAD_COUNT }, (_, i) => {
            const { name, usable } = padLabel(pads[i]);
            const filled = pads[i] != null;
            const isOver = drag != null && drag.over === i;
            return (
              <button
                key={i}
                type="button"
                data-pad-index={i}
                data-no-swipe=""
                aria-label={filled ? `Pad ${i + 1}: ${name ?? "sound"}` : `Pad ${i + 1}: empty`}
                aria-disabled={filled && !usable ? true : undefined}
                onPointerDown={(e) => {
                  if (e.pointerType === "mouse" && e.button !== 0) return; // a right or middle click is not a press
                  if (!filled) return;
                  if (usable) {
                    useDjBoard.getState().triggerPad(i);
                    setPressed(i);
                  }
                  controller.start(e, { kind: "pad", pad: i, fxId: pads[i] as string }, name ?? "Sound");
                }}
                onPointerUp={() => setPressed((p) => (p === i ? null : p))}
                onPointerLeave={() => setPressed((p) => (p === i ? null : p))}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  // Space is also the app's play/pause key: preventDefault above tells KeyboardShortcuts this key is taken, so on a pad it plays the pad and nothing else.
                  if (!filled || !usable || e.repeat) return;
                  lastKeyAt.current = Date.now();
                  useDjBoard.getState().triggerPad(i);
                  setPressed(i);
                }}
                onKeyUp={(e) => {
                  if (e.key === "Enter" || e.key === " ") e.preventDefault(); // the browser would send a click for Space on key-up
                  setPressed((p) => (p === i ? null : p));
                }}
                onClick={(e) => {
                  // A mouse or finger already played the pad on press, and the keyboard on key-down. A click with no detail comes from assistive technology or voice control, which send only a click.
                  if (e.detail !== 0 || !filled || !usable || Date.now() - lastKeyAt.current < 500) return;
                  useDjBoard.getState().triggerPad(i);
                  setPressed(i);
                  setTimeout(() => setPressed((p) => (p === i ? null : p)), 150);
                }}
                className={`relative flex min-h-24 min-w-0 touch-none select-none flex-col overflow-hidden items-center justify-center gap-1 rounded-card border-2 p-2 text-center text-sm transition-transform ${
                  isOver ? "border-accent bg-accent/20" : filled ? "border-accent-purple/60 bg-surface-raised" : "border-dashed border-border/40 bg-surface-raised/50"
                } ${pressed === i ? "scale-95 shadow-[0_0_14px_var(--accent-purple)]" : ""} ${filled && !usable ? "opacity-50" : ""}`}
              >
                <span className="text-[10px] font-semibold text-muted">PAD {i + 1}</span>
                {filled ? (
                  <>
                    <span className="line-clamp-2 w-full min-w-0 font-semibold [overflow-wrap:anywhere]">{name ?? "Missing sound"}</span>
                    {!usable && name && <span className="text-[10px] text-muted">not for this playlist</span>}
                  </>
                ) : (
                  <span className="text-xs text-muted">Drop a sound here</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <Turntable
            recordName={recordLabel({
              record,
              name: record ? byId.get(record)?.name : undefined,
              usable: record ? (byId.get(record) ? isHalloweenFx(byId.get(record)!) === spooky : false) : true,
              inUse: recordInUse,
              status: recordStatus,
            })}
            dropHint={drag != null && drag.overDisc}
          />
          <div className="min-w-0 flex-1 basis-48 text-xs text-muted">
            <p>
              <span className="font-semibold text-foreground">Turntable.</span> Hold the disc and turn it to scratch: forwards plays the record forwards, backwards plays it backwards, faster turning is faster and higher, and holding it still is
              silence. Let go of a spinning disc and it slows down by itself. Drop any sound from the list on the disc to scratch that instead. This is your own scratch, at the Scratch volume in Settings; the Auto DJ still scratches on its own.
            </p>
            {record != null && (
              <button type="button" onClick={() => useDjBoard.getState().setRecord(null)} className="btn-outline mt-2 !text-xs">
                Use the built-in record
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="min-w-0 flex-1">
            <span className="sr-only">Search the sounds</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search your FX sounds"
              data-no-swipe=""
              className="min-h-9 w-full rounded-full bg-surface-raised px-3 text-sm text-foreground outline-none focus-visible:outline-2 focus-visible:outline-accent"
            />
          </label>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Sound type">
            {CATEGORY_FILTERS.map((c) => (
              <button
                key={c.value}
                type="button"
                onClick={() => setCategory(c.value)}
                aria-pressed={category === c.value}
                className={`rounded-full px-2.5 py-1 text-xs ${category === c.value ? "bg-accent-purple text-white" : "bg-surface-raised text-muted hover:text-foreground"}`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto overscroll-contain" aria-label="FX sounds" data-no-swipe="">
          {!fxLibraryLoaded ? (
            <li className="p-2 text-xs text-muted">Loading your FX sounds…</li>
          ) : list.length === 0 ? (
            <li className="p-2 text-xs text-muted">{eligible.length === 0 ? "No FX sounds for this playlist yet. Add some in the FX tab of your Music Library." : "No sounds match."}</li>
          ) : (
            list.map((fx) => {
              const onPad = pads.indexOf(fx.id);
              return (
                <li key={fx.id}>
                  <div
                    onPointerDown={(e) => controller.start(e, { kind: "row", fxId: fx.id }, fx.name)}
                    className={`flex cursor-grab select-none items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-surface-raised ${previewing === fx.id ? "bg-accent-purple/20" : ""}`}
                    style={{ touchAction: "pan-y" }}
                    title="Tap to hear it. Drag it onto a pad."
                  >
                    <span aria-hidden="true" className="text-muted">
                      ⠿
                    </span>
                    <span className="min-w-0 flex-1 truncate">{fx.name}</span>
                    {onPad >= 0 && <span className="shrink-0 rounded-full bg-accent-purple/30 px-2 text-[10px]">Pad {onPad + 1}</span>}
                    <span className="shrink-0 text-[10px] text-muted">{CATEGORY_LABEL[fx.category] ?? fx.category}</span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted">{formatTime(fx.durationSec)}</span>
                  </div>
                </li>
              );
            })
          )}
        </ul>
      </section>

      {drag && (
        <div
          className="pointer-events-none fixed z-[70] max-w-48 -translate-x-1/2 -translate-y-1/2 truncate rounded-full bg-accent-purple px-3 py-1.5 text-xs font-semibold text-white shadow-elevate-lg"
          style={{ left: drag.x, top: drag.y }}
          aria-hidden="true"
        >
          {drag.label}
        </div>
      )}
    </>
  );
}
