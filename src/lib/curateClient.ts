/**
 * The app's side of "Create with DJ": whether the sheet is open, and the one call to the server that turns a request into a
 * previewed playlist. Nothing is saved until the person saves it (CreateWithDjSheet.tsx makes it a normal playlist). One that is played without saving is kept
 * here, in memory only, so it can still be saved while it plays (components/UnsavedMixBar.tsx); dismissing it or reloading the page removes it.
 */
import { create } from "zustand";
import type { CurationPreview } from "@/lib/curate/curate";
import type { DiscoverSuggestion } from "@/lib/curate/discover";
import type { ListSuggestion } from "@/lib/songList";
import type { CurationSpec } from "@/lib/curate/spec";
import { GENRE_TRANSITIONS_ENABLED } from "@/lib/featureFlags";
import { useGenreTransitions } from "@/lib/genreTransitionStore";

export type CurateResult =
  | { kind: "clarification"; question: string; notes: string[] }
  | { kind: "preview"; preview: CurationPreview; discover: DiscoverSuggestion[]; fromList?: ListSuggestion[]; usedModel: { spec: boolean; refine: boolean } };

export interface CurateInput {
  request?: string;
  answer?: string;
  spec?: CurationSpec;
  seed?: number;
}

/** Asks the server to curate. Throws an Error with a plain message on failure. */
export async function requestCuration(input: CurateInput): Promise<CurateResult> {
  let res: Response;
  try {
    res = await fetch("/api/ai/curate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...input, genreFlow: GENRE_TRANSITIONS_ENABLED && useGenreTransitions.getState().settings.enabled }) });
  } catch {
    throw new Error("Couldn't reach the DJ. Check your connection and try again.");
  }
  const body = (await res.json().catch(() => null)) as (CurateResult & { error?: string }) | null;
  if (!res.ok || !body || !("kind" in body)) throw new Error((body as { error?: string } | null)?.error ?? `The DJ couldn't build that (error ${res.status}).`);
  return body;
}

interface CurateUi {
  open: boolean;
  /** Starts the sheet with this request filled in (the example chips and "Create with DJ" with no text pass none). */
  initialRequest: string;
  show: (initialRequest?: string) => void;
  close: () => void;
  /** The playlist being played without having been saved, or null. */
  draft: DraftPlaylist | null;
  setDraft: (draft: DraftPlaylist | null) => void;
  /** A preview not yet played or saved, set aside while its person looks at an artist; the next opening of the sheet brings it back. */
  kept: KeptPreview | null;
  keep: (kept: KeptPreview | null) => void;
}

export interface KeptPreview {
  request: string;
  result: Extract<CurateResult, { kind: "preview" }>;
  removed: Set<string>;
}

export interface DraftPlaylist {
  title: string;
  trackIds: string[];
}

export const useCurateUi = create<CurateUi>()((set) => ({
  open: false,
  initialRequest: "",
  draft: null,
  setDraft: (draft) => set({ draft }),
  kept: null,
  keep: (kept) => set({ kept }),
  show: (initialRequest = "") => set({ open: true, initialRequest }),
  close: () => set({ open: false }),
}));

export const EXAMPLE_REQUESTS = ["something like Sabrina Carpenter", "90s R&B for a workout, clean only", "late-night chill house for a dinner party", "an hour of upbeat country for a road trip", "trap bangers, 30 minutes"];
