"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { EditableCell } from "@/components/AdminMusicTable";
import { FX_CATEGORY_LIST, FX_PAGE_SIZES, formatFxLength, fxEditProblem, type FxFilter, type FxRow, type FxSortDir, type FxSortKey } from "@/lib/adminFx";
import { splitTagInput } from "@/lib/adminMusic";
import type { FxCategory, FxSound } from "@/types/music";

type Counts = { total: number; categories: Record<string, number>; locked: number; untagged: number };
/** `counts` is null unless the request asked for them (they do not depend on the search). */
type Page = { rows: FxRow[]; total: number; page: number; pages: number; pageSize: number; counts: Counts | null };

// The first column (play button and name) stays pinned while the rest scroll sideways, so the sound is always named.
const NAME_W = "w-[230px] min-w-[230px] max-w-[230px] sm:w-[280px] sm:min-w-[280px] sm:max-w-[280px]";

const COLUMNS: { key: FxSortKey | "tags" | "locked" | "file" | "by" | "actions"; label: string; sortable: boolean; className: string }[] = [
  { key: "name", label: "Sound", sortable: true, className: `sticky left-0 z-20 border-r border-border-subtle ${NAME_W}` },
  { key: "category", label: "Kind", sortable: true, className: "w-[130px] min-w-[130px]" },
  { key: "duration", label: "Length", sortable: true, className: "w-[90px] min-w-[90px]" },
  { key: "bpm", label: "BPM", sortable: true, className: "w-[90px] min-w-[90px]" },
  { key: "key", label: "Key", sortable: true, className: "w-[100px] min-w-[100px]" },
  { key: "tags", label: "Tags", sortable: false, className: "w-[220px] min-w-[220px]" },
  { key: "locked", label: "Only for playlists", sortable: false, className: "w-[170px] min-w-[170px]" },
  { key: "file", label: "File", sortable: false, className: "w-[220px] min-w-[220px]" },
  { key: "by", label: "Added by", sortable: false, className: "w-[170px] min-w-[170px]" },
  { key: "added", label: "Added", sortable: true, className: "w-[120px] min-w-[120px]" },
  { key: "actions", label: "", sortable: false, className: "w-[170px] min-w-[170px]" },
];

const KIND_LABEL: Record<FxCategory, string> = { transition: "Transition", loop: "Loop", effect: "Effect", background: "Background", vocal: "Vocal" };

function SortHeader({ column, sort, dir, onSort }: { column: (typeof COLUMNS)[number]; sort: FxSortKey; dir: FxSortDir; onSort: (key: FxSortKey) => void }) {
  const active = column.sortable && column.key === sort;
  return (
    <th
      scope="col"
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}
      className={`sticky top-0 z-10 bg-surface-raised px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted ${column.className} ${column.className.includes("sticky left") ? "z-30" : ""}`}
    >
      {column.sortable ? (
        <button type="button" onClick={() => onSort(column.key as FxSortKey)} className={`inline-flex items-center gap-1 uppercase tracking-wide hover:text-foreground ${active ? "text-foreground" : ""}`}>
          {column.label}
          <span aria-hidden="true">{active ? (dir === "asc" ? "▲" : "▼") : ""}</span>
        </button>
      ) : (
        column.label
      )}
    </th>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-full px-3 py-1.5 text-sm font-medium ${active ? "bg-accent-purple text-white" : "bg-surface-raised text-muted hover:bg-surface-hover hover:text-foreground"}`}
    >
      {children}
    </button>
  );
}

const dateText = (ms: number) => new Date(ms).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });

/**
 * The FX catalog: every FX sound in one table the admin can play, search, sort, edit in place and delete. The sound's name is pinned on the left; the other
 * columns scroll sideways. Edits and deletes are made on the shared sound, so every account sees them (after its next refresh). Deleting removes the sound
 * and its audio file for good, so it asks twice.
 */
export function AdminFxTable() {
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<FxSortKey>("name");
  const [dir, setDir] = useState<FxSortDir>("asc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(50);
  const [category, setCategory] = useState<FxCategory | null>(null);
  const [filter, setFilter] = useState<FxFilter>("all");
  const [data, setData] = useState<Page | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  // The reload number the counts were last fetched for: they are asked for again after an edit, a delete or Refresh, not on every search.
  const countsFor = useRef(-1);
  // Which request the rows on screen answer; while it is not the current one, a load is in flight.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const requestQuery = new URLSearchParams({
    q,
    page: String(page),
    pageSize: String(pageSize),
    sort,
    dir,
    ...(category ? { category } : {}),
    ...(filter !== "all" ? { filter } : {}),
  }).toString();
  const requestKey = `${requestQuery}#${reload}`;
  const loading = loadedFor !== requestKey;

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(input.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [input]);

  useEffect(() => {
    const controller = new AbortController();
    const withCounts = countsFor.current !== reload;
    fetch(`/api/admin/fx?${requestQuery}${withCounts ? "&counts=1" : ""}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `The catalog could not be loaded (${res.status}).`);
        return (await res.json()) as Page;
      })
      .then((next) => {
        if (next.counts) {
          countsFor.current = reload;
          setCounts(next.counts);
        }
        setData(next);
        setError(null);
        setPage(next.page);
      })
      .catch((err: unknown) => {
        if ((err as Error).name !== "AbortError") setError((err as Error).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadedFor(requestKey);
      });
    return () => controller.abort();
  }, [requestQuery, requestKey, reload]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const stopPlaying = useCallback(() => {
    audioRef.current?.pause();
    audioRef.current = null;
    setPlayingId(null);
  }, []);

  // Leaving the page silences whatever is playing.
  useEffect(() => stopPlaying, [stopPlaying]);

  function togglePlay(row: FxRow) {
    if (playingId === row.id) return stopPlaying();
    stopPlaying();
    setError(null);
    const audio = new Audio(row.sourceUrl);
    audioRef.current = audio;
    setPlayingId(row.id);
    audio.addEventListener("ended", () => {
      if (audioRef.current === audio) stopPlaying();
    });
    audio.addEventListener("error", () => {
      if (audioRef.current !== audio) return;
      stopPlaying();
      setError(`${row.name} could not be played. The audio file may be missing.`);
    });
    audio.play().catch(() => {
      if (audioRef.current !== audio) return;
      stopPlaying();
      setError(`${row.name} could not be played.`);
    });
  }

  function onSort(key: FxSortKey) {
    if (key === sort) setDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSort(key);
      setDir(key === "added" ? "desc" : "asc");
    }
    setPage(1);
  }

  function pick(next: { category?: FxCategory | null; filter?: FxFilter }) {
    if (next.category !== undefined) setCategory(next.category);
    if (next.filter !== undefined) setFilter(next.filter);
    setPage(1);
  }

  const replaceRow = useCallback((row: FxRow) => {
    setData((d) => (d ? { ...d, rows: d.rows.map((r) => (r.id === row.id ? row : r)) } : d));
  }, []);

  /** Saves a change to one sound's name, kind, BPM, key, tags or playlists. Returns an error message, or null when it was saved. */
  async function saveEdit(row: FxRow, patch: Record<string, unknown>, what: string): Promise<string | null> {
    setBusyId(row.id);
    try {
      const res = await fetch(`/api/fx/${row.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      const body = (await res.json().catch(() => null)) as (FxSound & { error?: string }) | null;
      if (!res.ok || !body) {
        const message = body?.error ?? `The change could not be saved (${res.status}).`;
        setError(message);
        return message;
      }
      replaceRow({ ...row, name: body.name, category: body.category, bpm: body.bpm ?? null, key: body.key ?? null, tags: body.tags, playlistAffinity: body.playlistAffinity });
      setError(null);
      setNotice(`Saved ${what} for ${body.name}.`);
      // The counts above the table (no tags, playlist-only, each kind) change with an edit.
      setReload((n) => n + 1);
      return null;
    } catch {
      const message = "The change could not be saved. Check the connection and try again.";
      setError(message);
      return message;
    } finally {
      setBusyId(null);
    }
  }

  /** The kind menu shows the new pick straight away; if the save fails the old kind comes back. */
  async function changeKind(row: FxRow, next: FxCategory) {
    replaceRow({ ...row, category: next });
    const problem = await saveEdit(row, { category: next }, "kind");
    if (problem) replaceRow(row);
  }

  async function deleteRow(row: FxRow) {
    setBusyId(row.id);
    try {
      const res = await fetch(`/api/fx/${row.id}`, { method: "DELETE" });
      if (!res.ok) {
        setError(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `${row.name} could not be deleted (${res.status}).`);
        return;
      }
      if (playingId === row.id) stopPlaying();
      setConfirmingId(null);
      setError(null);
      setNotice(`Deleted ${row.name}.`);
      setReload((n) => n + 1);
    } catch {
      setError("The sound could not be deleted. Check the connection and try again.");
    } finally {
      setBusyId(null);
    }
  }

  const first = data && data.total > 0 ? (data.page - 1) * data.pageSize + 1 : 0;
  const last = data ? Math.min(data.page * data.pageSize, data.total) : 0;
  const n = (value: number) => value.toLocaleString("en-US");

  const pager = (
    <div className="flex items-center gap-2 text-sm">
      <button type="button" disabled={!data || data.page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="rounded-lg bg-surface-raised px-3 py-1.5 hover:bg-surface-hover disabled:opacity-40">
        Previous
      </button>
      <span className="text-muted tabular-nums">
        Page {data?.page ?? 1} of {data?.pages ?? 1}
      </span>
      <button type="button" disabled={!data || data.page >= data.pages} onClick={() => setPage((p) => p + 1)} className="rounded-lg bg-surface-raised px-3 py-1.5 hover:bg-surface-hover disabled:opacity-40">
        Next
      </button>
    </div>
  );

  return (
    <div className="flex flex-col gap-3 min-w-0">
      {notice && (
        <p role="status" className="sticky top-2 z-40 rounded-lg bg-emerald-950 border border-emerald-500/40 px-3 py-2 text-sm text-emerald-400 shadow-lg">
          ✓ {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="sticky top-2 z-40 flex items-start justify-between gap-3 rounded-lg bg-red-950 border border-red-500/40 px-3 py-2 text-sm text-red-400 shadow-lg">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="shrink-0 font-semibold underline hover:text-red-300">
            Dismiss
          </button>
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Search name, file, kind, tag, playlist, BPM or key…"
          aria-label="Search the FX catalog"
          className="min-w-[220px] flex-1 rounded-lg bg-surface-raised px-3 py-2 text-sm text-foreground placeholder:text-faint"
        />
        <label className="flex items-center gap-2 text-sm text-muted">
          Rows
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
            className="rounded-lg bg-surface-raised px-2 py-2 text-sm text-foreground"
          >
            {FX_PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => setReload((r) => r + 1)} className="rounded-lg bg-surface-raised px-3 py-2 text-sm hover:bg-surface-hover">
          Refresh
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter the FX sounds">
        <Chip active={category === null && filter === "all"} onClick={() => pick({ category: null, filter: "all" })}>
          All{counts ? ` (${n(counts.total)})` : ""}
        </Chip>
        {FX_CATEGORY_LIST.map((c) => (
          <Chip key={c} active={category === c} onClick={() => pick({ category: category === c ? null : c })}>
            {KIND_LABEL[c]}
            {counts ? ` (${n(counts.categories[c] ?? 0)})` : ""}
          </Chip>
        ))}
        <span className="mx-1 h-5 w-px bg-border-subtle" aria-hidden="true" />
        <Chip active={filter === "locked"} onClick={() => pick({ filter: filter === "locked" ? "all" : "locked" })}>
          🔒 Only for playlists{counts ? ` (${n(counts.locked)})` : ""}
        </Chip>
        <Chip active={filter === "untagged"} onClick={() => pick({ filter: filter === "untagged" ? "all" : "untagged" })}>
          No tags{counts ? ` (${n(counts.untagged)})` : ""}
        </Chip>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
        <p>
          {data
            ? data.total === 0
              ? "No sounds match."
              : `Showing ${n(first)}–${n(last)} of ${n(data.total)} ${data.total === 1 ? "sound" : "sounds"}`
            : "Loading…"}
        </p>
        {pager}
      </div>

      <div className={`overflow-auto rounded-lg border border-border-subtle md:max-h-[calc(100dvh-20rem)] min-h-[200px] transition-opacity ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
        <table className="w-full min-w-[1400px] border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              {COLUMNS.map((c) => (
                <SortHeader key={c.key} column={c} sort={sort} dir={dir} onSort={onSort} />
              ))}
            </tr>
          </thead>
          <tbody>
            {data?.rows.map((row) => {
              const busy = busyId === row.id;
              const playing = playingId === row.id;
              const cell = "px-3 py-2 align-top border-b border-border-subtle group-hover:bg-surface-hover";
              return (
                <tr key={row.id} className="group">
                  <td className={`sticky left-0 z-10 bg-surface p-0 align-top border-b border-r border-border-subtle group-hover:bg-surface-hover ${NAME_W}`}>
                    <div className="flex items-start gap-2 px-3 py-2">
                      <button
                        type="button"
                        onClick={() => togglePlay(row)}
                        aria-label={`${playing ? "Stop" : "Play"} ${row.name}`}
                        aria-pressed={playing}
                        title={playing ? "Stop" : "Play the whole sound"}
                        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${playing ? "bg-accent-purple text-white" : "bg-surface-raised text-accent-teal hover:text-accent-purple"}`}
                      >
                        <span aria-hidden="true" className="text-xs leading-none">
                          {playing ? "■" : "▶"}
                        </span>
                      </button>
                      <div className="min-w-0 flex-1">
                        <EditableCell
                          label={`Name of ${row.name}`}
                          initial={row.name}
                          placeholder="Sound name"
                          display={<span className="line-clamp-2 break-words">{row.name}</span>}
                          onSave={async (text) => fxEditProblem("name", text) ?? saveEdit(row, { name: text }, "name")}
                        />
                      </div>
                    </div>
                  </td>
                  <td className={cell}>
                    <select
                      value={row.category}
                      disabled={busy}
                      aria-label={`Kind of ${row.name}`}
                      onChange={(e) => void changeKind(row, e.target.value as FxCategory)}
                      className="w-full rounded bg-surface-raised px-2 py-1.5 text-sm text-foreground disabled:opacity-60"
                    >
                      {FX_CATEGORY_LIST.map((c) => (
                        <option key={c} value={c}>
                          {KIND_LABEL[c]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className={`${cell} tabular-nums`} title={`${row.durationSec} seconds`}>
                    {formatFxLength(row.durationSec)}
                  </td>
                  <td className={`${cell} tabular-nums`}>
                    <EditableCell
                      label={`BPM of ${row.name}`}
                      initial={row.bpm != null ? String(Math.round(row.bpm * 100) / 100) : ""}
                      inputMode="decimal"
                      placeholder="e.g. 128"
                      display={row.bpm != null ? Math.round(row.bpm * 10) / 10 : <span className="text-faint">—</span>}
                      onSave={async (text) => {
                        if (text.trim() === "") return saveEdit(row, { bpm: null }, "BPM");
                        const bpm = Number(text);
                        return Number.isFinite(bpm) && bpm > 0 && bpm <= 1000 ? saveEdit(row, { bpm }, "BPM") : "Type a BPM from 1 to 1000, or leave it empty.";
                      }}
                    />
                  </td>
                  <td className={cell}>
                    <EditableCell
                      label={`Key of ${row.name}`}
                      initial={row.key ?? ""}
                      placeholder="A minor, 8A…"
                      display={row.key ?? <span className="text-faint">—</span>}
                      onSave={async (text) => fxEditProblem("key", text) ?? saveEdit(row, { key: text.trim() === "" ? null : text }, "key")}
                    />
                  </td>
                  <td className={cell}>
                    <EditableCell
                      label={`Tags of ${row.name}`}
                      initial={row.tags.join(", ")}
                      placeholder="riser, dark, …"
                      display={
                        row.tags.length === 0 ? (
                          <span className="text-faint">Add tags</span>
                        ) : (
                          <span className="flex flex-wrap gap-1">
                            {row.tags.map((t) => (
                              <span key={t} className="rounded-full bg-accent-purple/15 px-2 py-0.5 text-xs text-accent-purple">
                                {t}
                              </span>
                            ))}
                          </span>
                        )
                      }
                      onSave={async (text) => fxEditProblem("list", text) ?? saveEdit(row, { tags: splitTagInput(text) }, "tags")}
                    />
                  </td>
                  <td className={cell}>
                    <EditableCell
                      label={`Playlists for ${row.name}`}
                      initial={row.playlistAffinity.join(", ")}
                      placeholder="spooky, halloween"
                      display={
                        row.playlistAffinity.length === 0 ? (
                          <span className="text-faint">Any playlist</span>
                        ) : (
                          <span className="flex flex-wrap gap-1">
                            {row.playlistAffinity.map((t) => (
                              <span key={t} className="rounded-full bg-accent-teal/15 px-2 py-0.5 text-xs text-accent-teal">
                                🔒 {t}
                              </span>
                            ))}
                          </span>
                        )
                      }
                      onSave={async (text) => fxEditProblem("list", text) ?? saveEdit(row, { playlistAffinity: splitTagInput(text) }, "playlists")}
                    />
                  </td>
                  <td className={cell}>
                    <span className="block break-all text-xs text-muted">{row.fileName}</span>
                    <span className="block text-xs text-faint">{row.mimeType}</span>
                  </td>
                  <td className={cell}>
                    <span className="block break-all text-xs text-muted">{row.addedBy ?? "—"}</span>
                  </td>
                  <td className={`${cell} text-xs text-muted`}>{dateText(row.addedAt)}</td>
                  <td className={cell}>
                    {confirmingId === row.id ? (
                      <div className="flex flex-col gap-1.5" role="group" aria-label={`Delete ${row.name}?`}>
                        <span className="text-xs text-red-500">Delete for good? The audio file goes too.</span>
                        <div className="flex gap-1.5">
                          <button type="button" disabled={busy} onClick={() => void deleteRow(row)} className="rounded-lg bg-red-500 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-60">
                            {busy ? "Deleting…" : "Yes, delete"}
                          </button>
                          <button type="button" disabled={busy} onClick={() => setConfirmingId(null)} className="rounded-lg bg-surface-raised px-2.5 py-1 text-xs hover:bg-surface-hover">
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Delete ${row.name}`}
                        onClick={() => setConfirmingId(row.id)}
                        className="rounded-lg bg-red-500/15 px-2.5 py-1 text-xs font-semibold text-red-500 hover:bg-red-500/25"
                      >
                        Delete
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {data && data.rows.length === 0 && (
              <tr>
                <td colSpan={COLUMNS.length} className="px-3 py-8 text-center text-muted">
                  {q || category || filter !== "all" ? "No sounds match this search." : "There are no FX sounds yet."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-faint">
          Press ▶ to hear a whole sound, and ■ to stop it. Click a name, BPM, key, tags or playlists cell to edit it, then press Enter; the kind is a menu. &quot;Only for playlists&quot; reserves a
          sound for playlists with that theme (the Halloween sounds are for Spooky Music), and empty means any playlist may use it. A BPM or key is typed in by hand: FX are never analysed.
          Delete removes the sound and its audio file for every account and cannot be undone.
        </p>
        {pager}
      </div>
    </div>
  );
}
