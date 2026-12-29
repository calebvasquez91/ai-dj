"use client";

import { useEffect, useState } from "react";
import { useStore } from "@/lib/store";
import { useEqBoard } from "@/lib/eqBoardStore";
import { useDjMoves } from "@/lib/djMovesStore";
import { EQ_BAND_LABELS, EQ_BANDS, EQ_BOARD_MAX_DB, EQ_BOARD_MIN_DB, EQ_KILL_DB, handoffActive, handoffBarsLeft, type EqBand } from "@/lib/eqBoard";

/**
 * The mini EQ board: Low, Mid and High of the song that is playing, to play by hand. Each band has a slider and a Kill button. The sliders always show the real
 * value on the deck, so when the Auto DJ moves the EQ on its own (DJ EQ moves in Settings) they move by themselves; touch one and the DJ keeps its hands off the EQ
 * for a few bars, then goes back to its own moves ("Give it back" does that at once). While a mix is running the transition owns the filters, so the board waits.
 * `rail` is the tall, narrow form for the landscape DJ console: the sliders stretch to the height they are given and the status line moves into the tooltip.
 */
export function EqBoard({ compact = false, rail = false }: { compact?: boolean; rail?: boolean } = {}) {
  const live = useEqBoard((s) => s.live);
  const values = useEqBoard((s) => s.values);
  const held = useEqBoard((s) => s.held);
  const kills = useEqBoard((s) => s.kills);
  const touchedAtMs = useEqBoard((s) => s.touchedAtMs);
  const isTransitioning = useStore((s) => s.isTransitioning);
  const bpm = useStore((s) => (s.currentTrack ? s.trackAnalysis[s.currentTrack.id]?.bpm : null));
  const hasTrack = useStore((s) => s.currentTrack != null);
  const djEqOn = useDjMoves((s) => s.settings.djEq);

  // the hand-off ticks down by itself, so the board looks again every half second while it lasts
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (touchedAtMs == null) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [touchedAtMs]);

  // `now` can be a tick behind a fresh touch; a touch is never in the future, so the clock is never read before it
  const clock = Math.max(now, touchedAtMs ?? 0);
  const mine = handoffActive(touchedAtMs, clock, bpm);
  const barsLeft = handoffBarsLeft(touchedAtMs, clock, bpm);
  const disabled = !hasTrack || isTransitioning;

  const status = !hasTrack
    ? "Play a song to use the EQ."
    : isTransitioning
      ? "The DJ is mixing: the board is back in a moment."
      : mine
        ? `You have the EQ. The DJ hands back in ${barsLeft} ${barsLeft === 1 ? "bar" : "bars"}.`
        : djEqOn
          ? "The DJ is working the EQ on its own. Touch a slider to take over."
          : "DJ EQ moves are off (Settings), so only you move the EQ.";

  return (
    <section
      className={`card flex flex-col ${rail ? "h-full min-h-0 gap-1.5 p-2" : `gap-3 ${compact ? "p-3" : "p-4"}`}`}
      aria-label="EQ board"
      title={rail ? status : undefined}
      data-testid="eq-board"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-accent-purple">{rail ? "EQ" : "EQ board"}</h3>
        <button
          type="button"
          className="btn-outline !text-xs"
          disabled={disabled || (touchedAtMs == null && EQ_BANDS.every((b) => Math.abs(live[b]) < 0.25 && !kills[b]))}
          onClick={() => useEqBoard.getState().handBack()}
          title="Put every band flat and give the EQ back to the DJ"
          data-testid="eq-give-back"
        >
          Give it back
        </button>
      </div>
      <div className={`flex justify-center ${rail ? "min-h-0 flex-1 gap-3" : "items-end gap-6"}`} role="group" aria-label="EQ bands">
        {EQ_BANDS.map((band) => (
          // A band the listener is holding shows what they set (the deck follows within 30 ms): the live reading lags the audio, and a slider fed by it would snap
          // back under the thumb in the middle of a drag. Every other band shows the real value on the deck, so the DJ's own moves (and any it scheduled before
          // the touch) show.
          <Band key={band} band={band} db={mine && held[band] && !disabled ? values[band] : live[band]} killed={kills[band]} disabled={disabled} rail={rail} />
        ))}
      </div>
      <p className={`text-center text-[11px] text-muted ${rail ? "sr-only" : ""}`} data-testid="eq-status">
        {status}
      </p>
    </section>
  );
}

function Band({ band, db, killed, disabled, rail }: { band: EqBand; db: number; killed: boolean; disabled: boolean; rail: boolean }) {
  const label = EQ_BAND_LABELS[band];
  // a killed band reads as the bottom of the slider
  const shown = killed ? EQ_BOARD_MIN_DB : Math.max(EQ_BOARD_MIN_DB, Math.min(EQ_BOARD_MAX_DB, db));
  const readout = killed || db <= EQ_KILL_DB + 1 ? "killed" : `${db > 0.05 ? "+" : ""}${db.toFixed(0)} dB`;
  return (
    <div className={`flex flex-col items-center ${rail ? "min-h-0 gap-1" : "gap-1.5"}`}>
      <input
        type="range"
        min={EQ_BOARD_MIN_DB}
        max={EQ_BOARD_MAX_DB}
        step={0.5}
        value={shown}
        disabled={disabled}
        aria-label={`${label} EQ`}
        aria-valuetext={readout}
        data-testid={`eq-${band}`}
        data-no-swipe=""
        onChange={(e) => useEqBoard.getState().setBand(band, Number(e.target.value))}
        onPointerUp={() => useEqBoard.getState().logBand(band)}
        onKeyUp={() => useEqBoard.getState().logBand(band)}
        onDoubleClick={() => {
          useEqBoard.getState().setBand(band, 0);
          useEqBoard.getState().logBand(band);
        }}
        className={`${rail ? "min-h-16 w-8 flex-1" : "h-28 w-6"} cursor-pointer accent-accent-purple touch-none disabled:cursor-not-allowed disabled:opacity-50`}
        style={{ writingMode: "vertical-lr", direction: "rtl" }}
        title={`${label}: drag to move, double-click to put back to flat`}
      />
      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">{label}</span>
      <span className="text-[10px] tabular-nums text-muted" data-testid={`eq-${band}-readout`}>
        {readout}
      </span>
      <button
        type="button"
        aria-pressed={killed}
        disabled={disabled}
        onClick={() => useEqBoard.getState().toggleKill(band)}
        className={`btn-outline !px-2 !py-0.5 !text-[10px] ${killed ? "!border-accent-pink !text-accent-pink" : ""}`}
        title={`Kill the ${label.toLowerCase()} (press again to bring it back)`}
        data-testid={`eq-kill-${band}`}
      >
        Kill
      </button>
    </div>
  );
}
