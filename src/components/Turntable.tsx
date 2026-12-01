"use client";

import { useRef } from "react";
import { angleDelta, clampSpeed, smoothSpeed, speedReading } from "@/lib/scratchPlatter";
import { getPlatterPlayer } from "@/lib/platterBridge";

/** A disc held still this long (ms) before it is let go of is not thrown: it does not freewheel. */
const STILL_MS = 80;
/** One press of an arrow key turns the disc this far (radians), over a short moment. */
const KEY_TURN = 0.45;

interface TurntableProps {
  /** What is on the platter, for the label. */
  recordName: string;
  /** A sound is being dragged over the disc, so dropping it would put it on. */
  dropHint: boolean;
}

/**
 * The turntable disc on the DJ board: hold it and turn it and it scratches. Turn it forwards and the record plays forwards, turn it backwards and it plays backwards, faster turning is faster and
 * higher, and holding it still is silence; let go of a spinning disc and it carries on turning and slows down by itself. The sound is made by lib/platterPlayer.ts (a record that goes round, the
 * built-in one or any FX sound dropped on the disc). This is the person's own scratch: the Auto DJ's scratches are a separate thing that it does exactly as before. The picture turns by changing the
 * disc's style directly, not through React state, so it keeps up with a fast hand.
 */
export function Turntable({ recordName, dropHint }: TurntableProps) {
  const discRef = useRef<HTMLDivElement>(null);
  const picture = useRef(0); // the disc's angle on screen, radians
  const gesture = useRef<{ prev: number; prevT: number; lastMoveT: number; omega: number } | null>(null);

  const draw = (delta: number) => {
    picture.current += delta;
    if (discRef.current) discRef.current.style.transform = `rotate(${picture.current}rad)`;
  };

  const angleOf = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
  };

  const letGo = () => {
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    const still = performance.now() - g.lastMoveT > STILL_MS;
    getPlatterPlayer()?.release(still ? 0 : g.omega, draw);
  };

  return (
    <div className="flex flex-col items-center gap-2">
      <div
        data-turntable=""
        data-no-swipe=""
        role="application"
        aria-roledescription="turntable disc"
        tabIndex={0}
        aria-label="Turntable disc: turn it to scratch. Left and right arrow keys turn it."
        title="Hold the disc and turn it to scratch. Let go of a spinning disc and it slows down by itself."
        onPointerDown={(e) => {
          if (e.pointerType === "mouse" && e.button !== 0) return;
          try {
            e.currentTarget.setPointerCapture(e.pointerId); // keeps the moves coming when the hand strays off the disc
          } catch {
            // the pointer is already gone: turn the disc anyway while it is over it
          }
          getPlatterPlayer()?.grab();
          gesture.current = { prev: angleOf(e), prevT: e.timeStamp, lastMoveT: performance.now(), omega: 0 };
        }}
        onPointerMove={(e) => {
          const g = gesture.current;
          if (!g) return;
          const angle = angleOf(e);
          const delta = angleDelta(g.prev, angle);
          const dt = (e.timeStamp - g.prevT) / 1000;
          g.prev = angle;
          g.prevT = e.timeStamp;
          if (delta === 0) return;
          g.lastMoveT = performance.now();
          const reading = speedReading(delta, dt); // null for a gap too short to tell a speed from
          if (reading != null) g.omega = clampSpeed(smoothSpeed(g.omega, reading));
          draw(delta);
          getPlatterPlayer()?.spin(delta, dt);
        }}
        onPointerUp={letGo}
        onPointerCancel={letGo}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault(); // the arrow keys are also previous / next song (KeyboardShortcuts): on the disc they turn it
          const delta = e.key === "ArrowRight" ? KEY_TURN : -KEY_TURN;
          draw(delta);
          getPlatterPlayer()?.spin(delta, 0.06);
        }}
        className={`relative aspect-square w-36 shrink-0 touch-none select-none rounded-full outline-none focus-visible:outline-2 focus-visible:outline-accent ${
          dropHint ? "ring-4 ring-accent" : "ring-2 ring-border/30"
        }`}
        style={{ cursor: "grab" }}
      >
        <div ref={discRef} className="absolute inset-0 rounded-full" style={{ transform: "rotate(0rad)" }}>
          <svg viewBox="0 0 100 100" className="h-full w-full" aria-hidden="true">
            <circle cx="50" cy="50" r="49" fill="#0b0b10" />
            {[44, 39, 34, 29, 24].map((r) => (
              <circle key={r} cx="50" cy="50" r={r} fill="none" stroke="#2a2a38" strokeWidth="0.8" />
            ))}
            <path d="M50 4 A46 46 0 0 1 96 50" fill="none" stroke="#ffffff" strokeOpacity="0.1" strokeWidth="3" strokeLinecap="round" />
            <circle cx="50" cy="50" r="15" fill="url(#label-grad)" />
            <circle cx="50" cy="50" r="2" fill="#0b0b10" />
            <rect x="48.8" y="6" width="2.4" height="9" rx="1.2" fill="#f5f5fa" />
            <defs>
              <linearGradient id="label-grad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="var(--accent-purple)" />
                <stop offset="1" stopColor="var(--accent-pink)" />
              </linearGradient>
            </defs>
          </svg>
        </div>
      </div>
      <p className="max-w-36 truncate text-center text-[11px] text-muted" title={recordName}>
        {recordName}
      </p>
    </div>
  );
}
