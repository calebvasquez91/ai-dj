"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useCurateUi } from "@/lib/curateClient";
import { savePlaylistFromTracks } from "@/lib/savePlaylist";

/** Shown while a "Create with DJ" playlist is playing unsaved: save it as a normal playlist, or remove it (the music keeps playing). */
export function UnsavedMixBar() {
  const router = useRouter();
  const draft = useCurateUi((s) => s.draft);
  const [saving, setSaving] = useState(false);
  if (!draft) return null;

  async function save() {
    const saved = draft;
    if (!saved) return;
    setSaving(true);
    const id = await savePlaylistFromTracks(saved.title, saved.trackIds);
    setSaving(false);
    // A failure leaves the bar up, to try again; the store has already said why.
    if (!id) return;
    // Another list may have been played while this one was saving; its bar stays.
    if (useCurateUi.getState().draft === saved) useCurateUi.getState().setDraft(null);
    router.push(`/playlist?id=${id}`);
  }

  return (
    <div role="region" aria-label="Unsaved DJ playlist" className="flex items-center gap-2 border-t border-border/10 bg-surface-raised px-3 py-1.5">
      <p className="min-w-0 flex-1 truncate text-xs text-muted">
        Not saved: <span className="font-semibold text-foreground">{draft.title}</span> · {draft.trackIds.length} songs
      </p>
      <button type="button" className="btn text-xs" disabled={saving} onClick={() => void save()}>
        {saving ? "Saving…" : "Save playlist"}
      </button>
      <button type="button" className="btn-outline text-xs" disabled={saving} onClick={() => useCurateUi.getState().setDraft(null)}>
        Remove
      </button>
    </div>
  );
}
