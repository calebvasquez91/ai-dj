"use client";

import { useEffect } from "react";

/**
 * Keeps the app a fixed screen on a phone or tablet: no pinch-to-zoom and no double-tap zoom. The viewport tag (app/layout.tsx)
 * and `touch-action` (globals.css) cover Android and current browsers; iOS Safari ignores the viewport's `user-scalable=no`
 * and zooms by its own "gesture" events, which are stopped here. Two-finger touches themselves are left alone: cancelling their
 * touchmove would also freeze a slider while another finger is on the DJ board. Renders nothing.
 */
export function ZoomLock() {
  useEffect(() => {
    const stop = (e: Event) => e.preventDefault();
    // Safari-only events; harmless where they never fire.
    document.addEventListener("gesturestart", stop);
    document.addEventListener("gesturechange", stop);
    document.addEventListener("gestureend", stop);
    return () => {
      document.removeEventListener("gesturestart", stop);
      document.removeEventListener("gesturechange", stop);
      document.removeEventListener("gestureend", stop);
    };
  }, []);
  return null;
}
