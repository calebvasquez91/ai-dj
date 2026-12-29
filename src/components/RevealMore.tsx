"use client";

import { useEffect, useState, type ReactNode } from "react";

/** How many songs a long list draws at a time. */
export const REVEAL_PAGE = 100;

/** The box that scrolls the list, so "nearly at the end" is measured against it (the app scrolls its own panes, not the page). */
function scrollingParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

/**
 * Draws a long list a batch at a time, adding the next batch as its end comes near. Drawing thousands of songs at once freezes a phone's browser and
 * makes it reload the page. `items` stays whole for everything else; `visible` is its start, so positions in it are positions in the list. Put `more`
 * after the list: it is also a button, for when scrolling alone does not add the batch.
 */
export function useRevealed<T>(items: T[]): { visible: T[]; more: ReactNode } {
  const [shown, setShown] = useState(REVEAL_PAGE);
  const [end, setEnd] = useState<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!end || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        setShown((n) => n + REVEAL_PAGE);
      },
      { root: scrollingParent(end), rootMargin: "1200px 0px" }
    );
    observer.observe(end);
    return () => observer.disconnect();
    // `shown` is listed so that an end still in sight after a batch is noticed again
  }, [end, shown]);

  const left = items.length - shown;
  return {
    visible: left > 0 ? items.slice(0, shown) : items,
    more:
      left > 0 ? (
        <button ref={setEnd} type="button" className="btn-outline min-h-11 self-center justify-center" onClick={() => setShown((n) => n + REVEAL_PAGE)}>
          Show more ({left} left)
        </button>
      ) : null,
  };
}
