"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { useDjBoard } from "@/lib/djBoardStore";
import { HOLD_CANCEL_PX, HOLD_TO_PICK_MS, PAD_COUNT, recordLabel } from "@/lib/djBoardPads";
import { getEligibleFX, isHalloweenFx } from "@/lib/fxAffinity";
import { CloseIcon } from "@/components/Icons";
import { EqBoard } from "@/components/EqBoard";
import { SoundPicker } from "@/components/SoundPicker";
import { Turntable } from "@/components/Turntable";
import { DjConsoleTransport } from "@/components/DjConsoleTransport";
import { useIsLandscapeConsole } from "@/lib/useMediaQuery";
import type { FxSound } from "@/types/music";

/** What the list of sounds is open for: a pad (held), or the turntable disc. */
type PickerTarget = { kind: "pad"; pad: number } | { kind: "disc" };

/** How long the Reset all button waits for its second press (ms). */
const RESET_CONFIRM_MS = 3000;

/** How long after a hold opened the list the click that follows the release is still ignored (ms). */
const HELD_CLICK_WINDOW_MS = 600;

/**
 * The DJ board: a bank of pads you play by hand, opened by the FX button. Press a pad to play its sound, and press it again and again to stutter it (every press starts it over, it is
 * not a start/stop switch). Hold a pad and a list of sounds opens: pick one and it is on that pad (an empty pad opens the list when tapped, too). Reset all clears the whole board.
 * The sounds are the FX library's own, filtered by getEligibleFX like everywhere else (Halloween sounds only while Spooky Music plays). The pads play through the deck engine's
 * master graph (DualDeckStage + lib/padPlayer.ts), on top of whatever the Auto DJ is doing; nothing here switches the Auto DJ's own FX or scratches off.
 * A phone or touch tablet held sideways (useIsLandscapeConsole) gets the same board as one full-screen console that never scrolls: the EQ down the left, the pads in the middle, the turntable on the
 * right and the transport along the bottom. The pads, EQ and disc are the very same components and handlers in both forms.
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
  const landscape = useIsLandscapeConsole();

  const [picker, setPicker] = useState<PickerTarget | null>(null);
  const [pressed, setPressed] = useState<number | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  /** When a pad was last played from the keyboard, so the click some browsers send after it is not a second press. */
  const lastKeyAt = useRef(0);
  /** The hold in progress on a pad: its timer and where the press began. */
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  /** Set when a hold opened the list, so the click that follows the release is not taken as a tap. It clears itself shortly after, so it can never swallow a later click that has no press before it (voice control). */
  const heldOpened = useRef(false);
  const heldOpenedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markHeldOpened = () => {
    heldOpened.current = true;
    if (heldOpenedTimer.current) clearTimeout(heldOpenedTimer.current);
    heldOpenedTimer.current = setTimeout(() => {
      heldOpened.current = false;
    }, HELD_CLICK_WINDOW_MS);
  };

  // The saved pads are read once the page is up, and dropped when their sound has left the library.
  useEffect(() => useDjBoard.getState().load(), []);
  useEffect(() => {
    if (fxLibraryLoaded && fxLibrary.length > 0) useDjBoard.getState().prune(new Set(fxLibrary.map((f) => f.id))); // an empty library is a failed load, not an empty one
  }, [fxLibraryLoaded, fxLibrary]);

  const byId = useMemo(() => new Map(fxLibrary.map((f) => [f.id, f])), [fxLibrary]);
  const eligible = useMemo(() => getEligibleFX(fxLibrary, spooky), [fxLibrary, spooky]);

  const cancelHold = () => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  };
  useEffect(
    () => () => {
      cancelHold();
      if (heldOpenedTimer.current) clearTimeout(heldOpenedTimer.current);
    },
    []
  );

  // The Reset all button asks twice: the first press arms it, the second (within RESET_CONFIRM_MS) clears the board.
  useEffect(() => {
    if (!confirmReset) return;
    const timer = setTimeout(() => setConfirmReset(false), RESET_CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirmReset]);

  // Escape closes the list of sounds first, then the board.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (picker) setPicker(null);
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close, picker]);

  // The board closing takes the list and any hold with it (state adjusted during render, not in an effect).
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open) {
      setPicker(null);
      setConfirmReset(false);
      setPressed(null);
    }
  }
  useEffect(() => {
    if (!open) cancelHold();
  }, [open]);

  if (!open) return null;

  const padLabel = (fxId: string | null): { name: string | null; usable: boolean; fx: FxSound | undefined } => {
    if (!fxId) return { name: null, usable: false, fx: undefined };
    const fx = byId.get(fxId);
    if (!fx) return { name: fxLibraryLoaded ? null : "Loading…", usable: false, fx };
    return { name: fx.name, usable: isHalloweenFx(fx) === spooky, fx };
  };

  /** Opens the list for a pad, cutting off the sound the press had just started. */
  const openPickerForPad = (pad: number) => {
    useDjBoard.getState().stopPad(pad);
    setPressed(null);
    setPicker({ kind: "pad", pad });
  };

  const pickerCurrent = picker == null ? null : picker.kind === "pad" ? pads[picker.pad] : record;
  const pickerName = picker == null ? "" : picker.kind === "pad" ? `Pad ${picker.pad + 1}` : "the turntable disc";

  return (
    <>
      {!landscape && <div className="fixed inset-x-0 top-0 bottom-[var(--dock-h)] z-[55] bg-black/50" onClick={close} aria-hidden="true" />}
      <section
        aria-label="DJ board"
        data-layout={landscape ? "console" : "sheet"}
        className={
          landscape
            ? "fixed inset-0 z-[60] flex flex-col gap-2 overflow-hidden bg-surface pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[max(0.5rem,env(safe-area-inset-top))]"
            : "fixed left-[max(1rem,env(safe-area-inset-left))] right-[max(1rem,env(safe-area-inset-right))] bottom-[calc(var(--chrome-bottom)+0.5rem)] z-[60] mx-auto flex max-h-[calc(100dvh-var(--chrome-bottom)-4rem)] max-w-3xl flex-col gap-3 overflow-y-auto rounded-card bg-surface p-4 shadow-elevate-lg"
        }
        data-no-swipe=""
      >
        <div className="flex shrink-0 items-center justify-between">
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
            <button
              type="button"
              onClick={() => {
                if (!confirmReset) {
                  setConfirmReset(true);
                  return;
                }
                setConfirmReset(false);
                setPicker(null);
                useDjBoard.getState().reset();
              }}
              className={`btn-outline !text-xs ${confirmReset ? "!border-accent-pink !text-accent-pink" : ""}`}
              title="Take every sound off the pads and put the built-in record back on the disc"
            >
              {confirmReset ? "Tap again to reset" : "Reset all"}
            </button>
            <button type="button" onClick={close} className="btn-icon text-accent-purple hover:text-accent-pink" title="Close (Esc)" aria-label="Close the DJ board">
              <CloseIcon />
            </button>
          </div>
        </div>
        <p className={`-mt-1 text-xs text-muted ${landscape ? "sr-only" : ""}`}>
          Hold a pad to choose its sound from a list. Press a pad to play it, and press it again and again to stutter it. Reset all empties the whole board.
        </p>

        <div className={landscape ? "flex min-h-0 flex-1 gap-2" : "contents"}>
        {landscape && (
          <div className="w-[22%] min-w-32 max-w-56 shrink-0">
            <EqBoard compact rail />
          </div>
        )}
        <div className={landscape ? "grid min-h-0 min-w-0 flex-1 grid-cols-2 grid-rows-2 gap-2" : "grid grid-cols-2 gap-3 sm:grid-cols-4"} role="group" aria-label="Pads">
          {Array.from({ length: PAD_COUNT }, (_, i) => {
            const { name, usable } = padLabel(pads[i]);
            const filled = pads[i] != null;
            const isTarget = picker?.kind === "pad" && picker.pad === i;
            return (
              <button
                key={i}
                type="button"
                data-no-swipe=""
                aria-label={filled ? `Pad ${i + 1}: ${name ?? "sound"}. Hold to change the sound.` : `Pad ${i + 1}: empty. Hold to choose a sound.`}
                aria-disabled={filled && !usable ? true : undefined}
                aria-haspopup="dialog"
                onPointerDown={(e) => {
                  if (e.pointerType === "mouse" && e.button !== 0) return; // a right or middle click is not a press
                  heldOpened.current = false;
                  cancelHold();
                  hold.current = {
                    x: e.clientX,
                    y: e.clientY,
                    timer: setTimeout(() => {
                      hold.current = null;
                      markHeldOpened();
                      openPickerForPad(i);
                    }, HOLD_TO_PICK_MS),
                  };
                  if (filled && usable) {
                    useDjBoard.getState().triggerPad(i);
                    setPressed(i);
                  }
                }}
                onPointerMove={(e) => {
                  const h = hold.current;
                  if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > HOLD_CANCEL_PX) cancelHold(); // the finger is wandering off, not holding
                }}
                onPointerUp={() => {
                  cancelHold();
                  setPressed((p) => (p === i ? null : p));
                }}
                onPointerCancel={() => {
                  cancelHold();
                  setPressed((p) => (p === i ? null : p));
                }}
                onPointerLeave={() => {
                  cancelHold();
                  setPressed((p) => (p === i ? null : p));
                }}
                onContextMenu={(e) => {
                  // A right click, or the long press some phones turn into one: the same as holding the pad.
                  e.preventDefault();
                  cancelHold();
                  markHeldOpened();
                  openPickerForPad(i);
                }}
                onKeyDown={(e) => {
                  // The keyboard's way to the list is the context-menu key (or Shift+F10), as for a right click; Enter and Space play the pad.
                  if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                    e.preventDefault();
                    openPickerForPad(i);
                    return;
                  }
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
                  // The click that follows a hold (the list is already open) is not a tap.
                  if (heldOpened.current) {
                    heldOpened.current = false;
                    return;
                  }
                  // A tap on an empty pad has nothing to play, so it opens the list.
                  if (e.detail !== 0 && !filled) {
                    openPickerForPad(i);
                    return;
                  }
                  // A mouse or finger already played the pad on press, and the keyboard on key-down. A click with no detail comes from assistive technology or voice control, which send only a click.
                  if (e.detail !== 0 || !filled || !usable || Date.now() - lastKeyAt.current < 500) return;
                  useDjBoard.getState().triggerPad(i);
                  setPressed(i);
                  setTimeout(() => setPressed((p) => (p === i ? null : p)), 150);
                }}
                className={`relative flex ${landscape ? "min-h-0" : "min-h-24"} min-w-0 touch-none select-none [-webkit-touch-callout:none] flex-col overflow-hidden items-center justify-center gap-1 rounded-card border-2 p-2 text-center text-sm transition-transform ${
                  isTarget ? "border-accent bg-accent/20" : filled ? "border-accent-purple/60 bg-surface-raised" : "border-dashed border-border/40 bg-surface-raised/50"
                } ${pressed === i ? "scale-95 shadow-[0_0_14px_var(--accent-purple)]" : ""} ${filled && !usable ? "opacity-50" : ""}`}
              >
                <span className="text-[10px] font-semibold text-muted">PAD {i + 1}</span>
                {filled ? (
                  <>
                    <span className="line-clamp-2 w-full min-w-0 font-semibold [overflow-wrap:anywhere]">{name ?? "Missing sound"}</span>
                    {!usable && name && <span className="text-[10px] text-muted">not for this playlist</span>}
                  </>
                ) : (
                  <span className="text-xs text-muted">Hold to choose a sound</span>
                )}
              </button>
            );
          })}
        </div>

        {landscape ? (
          <div className="flex w-[26%] min-w-36 max-w-64 shrink-0 flex-col items-center justify-center gap-2 rounded-card bg-surface-raised p-2">
            <Turntable
              discSize="w-[clamp(5.5rem,36dvh,12rem)]"
              recordName={recordLabel({
                record,
                name: record ? byId.get(record)?.name : undefined,
                usable: record ? (byId.get(record) ? isHalloweenFx(byId.get(record)!) === spooky : false) : true,
                inUse: recordInUse,
                status: recordStatus,
              })}
            />
            <div className="flex flex-wrap justify-center gap-1.5">
              <button type="button" onClick={() => setPicker({ kind: "disc" })} aria-haspopup="dialog" className="btn-outline !text-xs">
                Choose a record
              </button>
              {record != null && (
                <button type="button" onClick={() => useDjBoard.getState().setRecord(null)} className="btn-outline !text-xs">
                  Built-in
                </button>
              )}
            </div>
          </div>
        ) : null}
        </div>

        {landscape && <DjConsoleTransport />}

        {!landscape && <EqBoard compact />}

        {!landscape && (
        <div className="flex flex-wrap items-center gap-4">
          <Turntable
            recordName={recordLabel({
              record,
              name: record ? byId.get(record)?.name : undefined,
              usable: record ? (byId.get(record) ? isHalloweenFx(byId.get(record)!) === spooky : false) : true,
              inUse: recordInUse,
              status: recordStatus,
            })}
          />
          <div className="min-w-0 flex-1 basis-48 text-xs text-muted">
            <p>
              <span className="font-semibold text-foreground">Turntable.</span> Hold the disc and turn it to scratch: forwards plays the record forwards, backwards plays it backwards, faster turning is faster and higher, and holding it still is
              silence. Let go of a spinning disc and it slows down by itself. Choose a record to scratch a different sound. This is your own scratch, at the Scratch volume in Settings; the Auto DJ still scratches on its own.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={() => setPicker({ kind: "disc" })} aria-haspopup="dialog" className="btn-outline !text-xs">
                Choose a record
              </button>
              {record != null && (
                <button type="button" onClick={() => useDjBoard.getState().setRecord(null)} className="btn-outline !text-xs">
                  Use the built-in record
                </button>
              )}
            </div>
          </div>
        </div>
        )}
      </section>

      {picker && (
        <SoundPicker
          forWhat={pickerName}
          sounds={eligible}
          loaded={fxLibraryLoaded}
          currentId={pickerCurrent}
          taggedAs={(fxId) => {
            const onPad = pads.indexOf(fxId);
            // A sound sits on one pad at a time, so picking one that is on another pad takes it off that pad: say so.
            if (picker.kind === "pad") return onPad >= 0 && onPad !== picker.pad ? `On Pad ${onPad + 1} (moves here)` : null;
            return onPad >= 0 ? `On Pad ${onPad + 1}` : null;
          }}
          onPick={(fxId) => {
            if (picker.kind === "pad") useDjBoard.getState().assign(picker.pad, fxId);
            else useDjBoard.getState().setRecord(fxId);
            setPicker(null);
          }}
          onClear={
            pickerCurrent != null
              ? () => {
                  if (picker.kind === "pad") useDjBoard.getState().clear(picker.pad);
                  else useDjBoard.getState().setRecord(null);
                  setPicker(null);
                }
              : undefined
          }
          onPreview={(fxId) => useDjBoard.getState().previewFx(fxId)}
          onClose={() => setPicker(null)}
        />
      )}
    </>
  );
}
