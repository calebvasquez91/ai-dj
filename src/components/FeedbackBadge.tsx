"use client";

import { useEffect } from "react";
import { create } from "zustand";
import { useIsAdmin } from "@/components/FeedbackOwnerProvider";

const CHECK_MS = 2 * 60_000;

const useUnread = create<{ count: number; refresh: () => Promise<void> }>((set) => ({
  count: 0,
  refresh: async () => {
    try {
      const res = await fetch("/api/admin/feedback/unread", { cache: "no-store" });
      const data = res.ok ? ((await res.json()) as { count?: unknown }) : null;
      if (typeof data?.count === "number") set({ count: data.count });
    } catch {
      // offline for a moment: keep the last count
    }
  },
}));

/** Mounted once in the app shell. For the owner only: asks how much feedback is new now, every two minutes while the app is on screen, and on coming back to it. */
export function FeedbackBadgeHost() {
  const isAdmin = useIsAdmin();
  const refresh = useUnread((s) => s.refresh);
  useEffect(() => {
    if (!isAdmin) return;
    const check = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    check();
    const timer = setInterval(check, CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [isAdmin, refresh]);
  return null;
}

/** The red count of new feedback; nothing at zero (always so for anyone but the owner). */
export function FeedbackBadge({ className = "" }: { className?: string }) {
  const count = useUnread((s) => s.count);
  if (count === 0) return null;
  return (
    <span role="status" aria-label={`${count} new feedback`} className={`flex h-5 min-w-5 items-center justify-center rounded-full bg-[#ff3b30] px-1.5 text-[11px] font-bold leading-none text-white ${className}`}>
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** On the inbox page: what is listed as of `asOf` has now been seen. */
export function MarkFeedbackSeen({ asOf }: { asOf: string }) {
  const refresh = useUnread((s) => s.refresh);
  useEffect(() => {
    fetch("/api/admin/feedback/unread", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ asOf }) })
      .then(refresh)
      .catch(() => {});
  }, [asOf, refresh]);
  return null;
}
