"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { filterSounds } from "@/lib/djBoardPads";
import { formatTime } from "@/lib/format";
import { CloseIcon } from "@/components/Icons";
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

interface SoundPickerProps {
  /** What the sound is for, e.g. "Pad 2" or "the turntable disc". */
  forWhat: string;
  /** The sounds the playlist may use. */
  sounds: FxSound[];
  /** Whether the library has finished loading. */
  loaded: boolean;
  /** The sound already there (its id), or null. */
  currentId: string | null;
  /** Where each sound already sits, to tag its row (e.g. "Pad 3"). */
  taggedAs: (fxId: string) => string | null;
  /** A sound was chosen. */
  onPick: (fxId: string) => void;
  /** Take the sound off (offered only when something is there). */
  onClear?: () => void;
  /** Play a sound once, to hear it before choosing. */
  onPreview: (fxId: string) => void;
  onClose: () => void;
}

/**
 * The list of sounds that opens when a pad is held (or the disc's "Choose a record" is pressed): search it, filter it by type, hear a sound with its play button, and tap a row to
 * put that sound on the pad that was held. Rows pick on click (not on release), so the finger that held the pad cannot choose by lifting.
 */
export function SoundPicker({ forWhat, sounds, loaded, currentId, taggedAs, onPick, onClear, onPreview, onClose }: SoundPickerProps) {
  const [category, setCategory] = useState<FxCategory | "all">("all");
  const [query, setQuery] = useState("");
  const [previewing, setPreviewing] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const list = useMemo(() => filterSounds(sounds, category, query), [sounds, category, query]);

  // Focus the dialog itself (not the search box, which would raise a phone's keyboard over the list), and give focus back to what opened it when it closes.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    return () => {
      if (opener && opener.isConnected) opener.focus();
    };
  }, []);

  // Tab stays inside the dialog (it is modal): from the last control it wraps to the first, and back.
  const keepTabInside = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = [...dialog.querySelectorAll<HTMLElement>("button, input, [href], [tabindex]:not([tabindex='-1'])")].filter((el) => !el.hasAttribute("disabled"));
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === dialog)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-[65] bg-black/50" onClick={onClose} aria-hidden="true" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Choose a sound for ${forWhat}`}
        tabIndex={-1}
        onKeyDown={keepTabInside}
        data-no-swipe=""
        className="fixed left-1/2 top-1/2 z-[66] flex max-h-[min(80dvh,34rem)] w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-card bg-surface p-4 shadow-elevate-lg outline-none"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="min-w-0 truncate text-sm heading">Choose a sound for {forWhat}</h3>
          <button type="button" onClick={onClose} className="btn-icon text-accent-purple hover:text-accent-pink" title="Close (Esc)" aria-label="Close the list of sounds">
            <CloseIcon />
          </button>
        </div>

        {onClear && (
          <button type="button" onClick={onClear} className="btn-outline self-start !text-xs" title={`Take the sound off ${forWhat}`}>
            Clear {forWhat}
          </button>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <label className="min-w-0 flex-1 basis-40">
            <span className="sr-only">Search the sounds</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search your FX sounds"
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

        <ul className="flex min-h-24 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain" aria-label="FX sounds">
          {!loaded ? (
            <li className="p-2 text-xs text-muted">Loading your FX sounds…</li>
          ) : list.length === 0 ? (
            <li className="p-2 text-xs text-muted">{sounds.length === 0 ? "No FX sounds for this playlist yet. Add some in the FX tab of your Music Library." : "No sounds match."}</li>
          ) : (
            list.map((fx) => {
              const tag = taggedAs(fx.id);
              const isCurrent = fx.id === currentId;
              return (
                <li key={fx.id} className="flex items-stretch gap-1">
                  <button
                    type="button"
                    onClick={() => onPick(fx.id)}
                    aria-current={isCurrent ? "true" : undefined}
                    className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-surface-raised ${isCurrent ? "bg-accent-purple/20" : ""}`}
                  >
                    <span className="min-w-0 flex-1 truncate">{fx.name}</span>
                    {tag && <span className="shrink-0 rounded-full bg-accent-purple/30 px-2 text-[10px]">{tag}</span>}
                    <span className="shrink-0 text-[10px] text-muted">{CATEGORY_LABEL[fx.category] ?? fx.category}</span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted">{formatTime(fx.durationSec)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onPreview(fx.id);
                      setPreviewing(fx.id);
                      setTimeout(() => setPreviewing((p) => (p === fx.id ? null : p)), 600);
                    }}
                    aria-label={`Hear ${fx.name}`}
                    title="Hear it"
                    className={`shrink-0 rounded-lg px-3 text-xs hover:bg-surface-raised ${previewing === fx.id ? "bg-accent-purple/20 text-accent-purple" : "text-muted"}`}
                  >
                    ▶
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </div>
    </>
  );
}
