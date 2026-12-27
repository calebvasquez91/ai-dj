"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { InboxItem } from "@/lib/feedbackInbox";

const LABEL: Record<string, string> = {
  starting: "Bot starting…",
  running: "Bot working on a fix…",
  pr: "Fix ready to review",
  "no-change": "Bot found nothing to change",
  failed: "Bot couldn't finish",
};

/** Where the fix bot stands on one submission, and the button that starts it (or starts it again after it stopped without a fix). */
export function FixFeedbackButton({ id, fix, ready }: { id: string; fix: InboxItem["fix"]; ready: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canStart = ready && (!fix || fix.canRetry);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/feedback/${encodeURIComponent(id)}/fix`, { method: "POST" });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error || "Couldn't start the bot.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start the bot.");
    } finally {
      setBusy(false);
      router.refresh();
    }
  }

  if (!fix && !ready) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {fix && <span className="font-semibold">{LABEL[fix.status] ?? fix.status}</span>}
      {fix?.prUrl && (
        <a href={fix.prUrl} target="_blank" rel="noreferrer" className="text-accent-purple hover:text-accent-pink">
          Open the pull request
        </a>
      )}
      {canStart && (
        <button type="button" onClick={start} disabled={busy} className="btn-outline !px-3 !py-1 text-xs">
          {busy ? "Starting…" : fix ? "Try again" : "Fix this"}
        </button>
      )}
      {fix?.note && <span className="w-full text-muted">{fix.note}</span>}
      {error && (
        <span role="alert" className="w-full text-red-400">
          {error}
        </span>
      )}
    </div>
  );
}
