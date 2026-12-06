"use client";

import { useEffect, useState } from "react";
import { useDjActivity } from "@/lib/djActivityStore";
import { ACTIVITY_LABELS, ageLabel } from "@/lib/djActivity";
import { useStore } from "@/lib/store";
import { EqBoard } from "@/components/EqBoard";

/** How many lines of the feed the board shows at once. */
const SHOWN = 8;

/**
 * The AI DJ board, in the Mixer: what the DJ is doing, as it does it. The EQ board is its live face (the sliders move when the DJ works the EQ, and you can take them
 * over), and under it a feed of every move, newest first: EQ moves, stutters, scratches and every transition with the sound and style the DJ chose, plus your own touches.
 */
export function AiDjBoard() {
  const entries = useDjActivity((s) => s.entries);
  const autoDj = useStore((s) => s.autoDjEnabled);
  const isTransitioning = useStore((s) => s.isTransitioning);
  const why = useStore((s) => s.activeTransitionShortWhy);

  // the times in the feed move on by themselves
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <section className="flex flex-col gap-3" aria-label="AI DJ board" data-testid="ai-dj-board">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm heading">AI DJ board</h3>
        <span className={`text-[11px] font-semibold ${autoDj ? "text-accent-teal" : "text-muted"}`} data-testid="ai-dj-status">
          {isTransitioning ? `Mixing: ${why ?? "a transition"}` : autoDj ? "Auto DJ is on" : "Auto DJ is off"}
        </span>
      </div>
      <EqBoard compact />
      <div className="card flex flex-col gap-1 p-3" data-testid="ai-dj-feed">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">What the DJ did</p>
        {entries.length === 0 ? (
          <p className="text-xs text-muted">Nothing yet. Moves and mixes show up here as they happen.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-xs">
            {entries.slice(0, SHOWN).map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-2" data-kind={e.kind}>
                <span className={`rounded-full px-1.5 text-[10px] font-semibold ${e.kind === "you" ? "bg-accent-pink/20 text-accent-pink" : "bg-accent-purple/20 text-accent-purple"}`}>
                  {ACTIVITY_LABELS[e.kind]}
                </span>
                <span className="min-w-0 break-words">{e.text}</span>
                <span className="ml-auto text-[10px] text-muted">{ageLabel(e.atMs, now)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
