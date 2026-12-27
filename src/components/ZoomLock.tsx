"use client";

import { useEffect } from "react";

/**
 * Keeps the app a fixed screen on a phone or tablet: no pinch-to-zoom and no double-tap zoom. The viewport tag (app/layout.tsx)
 * and `touch-action` (globals.css) cover Android and current browsers; iOS Safari ignores the viewport's `user-scalable=no`
 * and zooms by its own "gesture" events, which are stopped here, along with any two-finger touch that would pinch the page.
 * Renders nothing.
 */
export function ZoomLock() {
  useEffect(() => {
    const stop = (e: Event) => e.preventDefault();
    const stopPinch = (e: TouchEvent) => {
      if (e.touches.length > 1) e.preventDefault();
    };
    // Safari-only events; harmless where they never fire.
    document.addEventListener("gesturestart", stop);
    document.addEventListener("gesturechange", stop);
    document.addEventListener("gestureend", stop);
    document.addEventListener("touchmove", stopPinch, { passive: false });
    return () => {
      document.removeEventListener("gesturestart", stop);
      document.removeEventListener("gesturechange", stop);
      document.removeEventListener("gestureend", stop);
      document.removeEventListener("touchmove", stopPinch);
    };
  }, []);
  return null;
}
