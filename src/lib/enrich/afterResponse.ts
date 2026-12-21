import { after } from "next/server";

/** Runs best-effort work after the response is sent (reading an uploaded song's cover). Where there is no request to attach it to (a test), it is skipped. */
export function afterResponse(work: () => Promise<unknown>): void {
  try {
    after(() => work().catch((err) => console.warn("background work failed:", err instanceof Error ? err.message : err)));
  } catch {
    // not inside a request
  }
}
