/** The body of POST /api/admin/enrich, checked. dryRun defaults to TRUE: nothing reaches the library until the admin approves and applies. */
export type EnrichScope = "all" | "missing-only" | "playlist" | "selected";
export const SCOPES: readonly EnrichScope[] = ["all", "missing-only", "playlist", "selected"];
export const MAX_SELECTED = 2000;

export type EnrichRequest =
  | { ok: true; scope: EnrichScope; playlistId?: string; trackIds?: string[]; dryRun: boolean }
  | { ok: false; error: string };

export function parseEnrichRequest(body: unknown): EnrichRequest {
  if (!body || typeof body !== "object") return { ok: false, error: "Invalid request body." };
  const b = body as { scope?: unknown; playlistId?: unknown; trackIds?: unknown; dryRun?: unknown };
  if (typeof b.scope !== "string" || !(SCOPES as readonly string[]).includes(b.scope)) return { ok: false, error: 'scope must be "all", "missing-only", "playlist" or "selected".' };
  const dryRun = b.dryRun === undefined ? true : b.dryRun === true ? true : b.dryRun === false ? false : null;
  if (dryRun === null) return { ok: false, error: "dryRun must be true or false." };
  const scope = b.scope as EnrichScope;
  if (scope === "playlist") {
    if (typeof b.playlistId !== "string" || b.playlistId === "") return { ok: false, error: "Choose a playlist." };
    return { ok: true, scope, playlistId: b.playlistId, dryRun };
  }
  if (scope === "selected") {
    if (!Array.isArray(b.trackIds) || b.trackIds.length === 0 || !b.trackIds.every((t) => typeof t === "string" && t !== "")) return { ok: false, error: "Choose at least one song." };
    if (b.trackIds.length > MAX_SELECTED) return { ok: false, error: `Choose at most ${MAX_SELECTED} songs at a time.` };
    return { ok: true, scope, trackIds: [...new Set(b.trackIds as string[])], dryRun };
  }
  return { ok: true, scope, dryRun };
}
