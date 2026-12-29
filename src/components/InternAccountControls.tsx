"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** Saves a change to an intern's account or shift, then shows the page as it is now. */
function useSave(userId: string) {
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

  return { state, put };
}

const SaveError = () => <span role="alert" className="text-xs text-red-400">Couldn&apos;t save</span>;

/** Ends a shift that was left open. */
export function EndShiftButton({ userId, shiftId, name }: { userId: string; shiftId: string; name: string }) {
  const { state, put } = useSave(userId);
  return (
    <>
      {state === "error" && <SaveError />}
      <button type="button" onClick={() => put({ endShift: shiftId })} disabled={state === "busy"} aria-label={`End ${name}'s shift`} className="btn-outline !px-3 !py-1 text-xs">
        End shift
      </button>
    </>
  );
}

/** Whether an account is one the interns use. */
export function InternAccountControls({ userId, label, intern }: { userId: string; label: string; intern: boolean }) {
  const { state, put } = useSave(userId);
  return (
    <span className="flex shrink-0 items-center gap-3 text-xs">
      {state === "error" && <SaveError />}
      <input type="checkbox" checked={intern} disabled={state === "busy"} onChange={(e) => put({ intern: e.target.checked })} aria-label={`${label} is an intern`} className="h-5 w-5 accent-[var(--accent)]" />
    </span>
  );
}
