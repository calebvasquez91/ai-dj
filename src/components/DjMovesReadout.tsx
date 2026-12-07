"use client";

import { StutterNoteSelect } from "@/components/StutterNoteSelect";
import { useDjMoves, type DjMoveKind } from "@/lib/djMovesStore";
import { DJ_EQ_ENABLED, ECHO_OUT_ENABLED, INSTRUMENTAL_BRIDGE_ENABLED, SCRATCH_ENABLED, STUTTER_ENABLED } from "@/lib/featureFlags";
import { useEffect } from "react";

/** `setting` is the on/off value a row's switch changes; a move with none (echo-out, which the DJ decides on its own, and instrumental bridge) is always on while its flag is. */
const ROWS: { kind: DjMoveKind; label: string; enabled: boolean; setting: "djEq" | "stutter" | "scratch" | null }[] = [
  { kind: "eq", label: "DJ EQ moves", enabled: DJ_EQ_ENABLED, setting: "djEq" },
  { kind: "stutter", label: "Stutter", enabled: STUTTER_ENABLED, setting: "stutter" },
  { kind: "scratch", label: "Scratch", enabled: SCRATCH_ENABLED, setting: "scratch" },
  { kind: "echoOut", label: "Echo-out", enabled: ECHO_OUT_ENABLED, setting: null },
  { kind: "bridge", label: "Instrumental bridge", enabled: INSTRUMENTAL_BRIDGE_ENABLED, setting: null },
];

/**
 * The DJ board's panel for the DJ moves: for each one whose flag is on, an on/off switch (the same value as in Settings), and the move it last planned with the reason
 * ("energy 0.82, 128 BPM, drop in 4 bars"). Renders nothing while every flag is off.
 */
export function DjMovesReadout() {
  const settings = useDjMoves((s) => s.settings);
  const readout = useDjMoves((s) => s.readout);
  const update = useDjMoves((s) => s.update);
  const load = useDjMoves((s) => s.load);
  const requestManualStutter = useDjMoves((s) => s.requestManualStutter);
  useEffect(load, [load]);
  const rows = ROWS.filter((r) => r.enabled);
  if (rows.length === 0) return null;
  return (
    <section className="card p-3 flex flex-col gap-2" aria-label="DJ moves">
      <h3 className="text-xs font-semibold text-muted uppercase tracking-wide">DJ moves</h3>
      <ul className="flex flex-col gap-1 text-xs">
        {rows.map((r) => {
          const on = r.setting ? settings[r.setting] : true;
          const text = <span className={`font-semibold ${on ? "text-accent-teal" : "text-muted"}`}>{r.label}: {on ? "on" : "off"}</span>;
          return (
            <li key={r.kind} className="flex flex-wrap items-center gap-x-2">
              {r.setting ? (
                <label className="flex min-h-8 cursor-pointer items-center gap-2">
                  <input type="checkbox" role="switch" aria-label={r.label} checked={on} onChange={(e) => update({ [r.setting!]: e.target.checked })} className="h-4 w-4 accent-[var(--accent)]" />
                  {text}
                </label>
              ) : (
                text
              )}
              {/* a switched-off move shows no old plan; stutter keeps its line because "Stutter now" works while it is off */}
              {(on || r.kind === "stutter") && readout[r.kind] && <span className="text-muted break-words">{readout[r.kind]}</span>}
            </li>
          );
        })}
      </ul>
      {STUTTER_ENABLED && (
        <div className="flex flex-wrap items-end gap-3">
          <StutterNoteSelect />
          <button type="button" className="btn-outline !text-xs" onClick={requestManualStutter} title="Stutter the playing song on the next beat">
            Stutter now
          </button>
        </div>
      )}
    </section>
  );
}
