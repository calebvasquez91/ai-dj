"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** The admin's controls for one account: whether it is an intern's, and ending a shift that was left open. */
export function InternAccountControls({ userId, label, intern, onShift }: { userId: string; label: string; intern: boolean; onShift: boolean }) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");

  async function put(body: object) {
    setState("busy");
    try {
      const res = await fetch(`/api/admin/interns/${encodeURIComponent(userId)}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error();
      setState("idle");
      router.refresh();
    } catch {
      setState("error");
    }
  }

  return (
    <span className="flex shrink-0 items-center gap-3 text-xs">
      {state === "error" && <span role="alert" className="text-red-400">Couldn&apos;t save</span>}
      {onShift && (
        <button type="button" onClick={() => put({ endShift: true })} disabled={state === "busy"} className="btn-outline !px-3 !py-1 text-xs">
          End shift
        </button>
      )}
      <input type="checkbox" checked={intern} disabled={state === "busy"} onChange={(e) => put({ intern: e.target.checked })} aria-label={`${label} is an intern`} className="h-5 w-5 accent-[var(--accent)]" />
    </span>
  );
}
