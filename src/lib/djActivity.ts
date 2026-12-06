// The AI DJ board's feed: every move the DJ makes (an EQ move, a stutter, a scratch, a transition) and every touch of the listener's own EQ, newest first. Pure: the
// list rules and the wording of the times; the store that holds the list is djActivityStore.ts.

export type ActivityKind = "eq" | "stutter" | "scratch" | "echoOut" | "bridge" | "transition" | "fx" | "filter" | "you";

export const ACTIVITY_LABELS: Record<ActivityKind, string> = {
  eq: "EQ",
  stutter: "Stutter",
  scratch: "Scratch",
  echoOut: "Echo out",
  bridge: "Bridge",
  transition: "Transition",
  fx: "FX",
  filter: "Filter",
  you: "You",
};

export interface ActivityEntry {
  id: number;
  atMs: number;
  kind: ActivityKind;
  text: string;
}

/** How many entries the feed keeps. */
export const ACTIVITY_MAX = 30;
/** The same line of the same kind this soon after its last appearance is the same move, not a new one. */
export const ACTIVITY_DUPLICATE_MS = 2000;

/** The list with a new entry at the front, or the same list when it repeats the newest entry of its kind a moment later. */
export function pushActivity(list: readonly ActivityEntry[], entry: ActivityEntry, max = ACTIVITY_MAX): ActivityEntry[] {
  const text = entry.text.trim();
  if (!text) return list as ActivityEntry[];
  const last = list.find((e) => e.kind === entry.kind);
  if (last && last.text === text && entry.atMs - last.atMs < ACTIVITY_DUPLICATE_MS) return list as ActivityEntry[];
  return [{ ...entry, text }, ...list].slice(0, max);
}

/** "just now", "12 s ago", "3 min ago". */
export function ageLabel(atMs: number, nowMs: number): string {
  const sec = Math.max(0, Math.round((nowMs - atMs) / 1000));
  if (sec < 5) return "just now";
  if (sec < 60) return `${sec} s ago`;
  const min = Math.floor(sec / 60);
  return min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ago`;
}
