"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/ui";
import { formatYears } from "@/lib/enrich/years";
import type { FieldProposal, ProposedValue, YearValue } from "@/lib/enrich/types";

type Summary = { songs: number; matched: number; unmatched: number; errors: number; pending: number; fieldsApproved: number; fieldsApplied: number; groups: { high: number; medium: number; low: number } };
type RunRow = { id: string; kind: string; dryRun: boolean; status: string; createdAt: string; appliedAt: string | null; revertedAt: string | null; keepUntil: string | null; scope: { scope?: string } };
type Dashboard = {
  ready: boolean;
  counts?: { queued: number; running: number; matched: number; unmatched: number; errors: number };
  hitRates?: { source: string; ran: number; hit: number; rate: number }[];
  runs?: RunRow[];
  autoEnrich?: boolean;
  providers: { id: string; label: string; ready: boolean; needs: string }[];
};
type Item = {
  id: string;
  trackId: string;
  label: string;
  status: string;
  matchConfidence: number | null;
  lastError: string | null;
  group: string;
  proposals: FieldProposal[];
  sources: { source: string; ran: boolean; hit: boolean }[];
  preview: string | null;
};
type Detail = { run: RunRow & { finishedAt: string | null }; summary: Summary; total: number; page: number; pages: number; items: Item[] };
type Scope = "missing-only" | "all" | "playlist" | "selected";
type Tab = "high" | "medium" | "low" | "unmatched" | "error";

const FIELD_LABEL: Record<string, string> = { title: "Title", artist: "Artist", artistCredit: "Artist credit", albumArtist: "Album artist", album: "Album", trackNumber: "Track", cover: "Cover", year: "Year", tags: "Tags" };
const EDITABLE = new Set(["title", "artist", "artistCredit", "albumArtist", "album", "trackNumber", "year", "tags"]);
const SOURCE_LABEL: Record<string, string> = { "file-tags": "file tags", acoustid: "AcoustID", musicbrainz: "MusicBrainz", discogs: "Discogs", lastfm: "Last.fm", llm: "Claude Haiku", "cover-art-archive": "Cover Art Archive", audio: "audio analysis", manual: "typed by you" };

/** A value as text for the diff ("—" when empty). */
export function showValue(v: ProposedValue | undefined): string {
  if (v == null || v === "") return "—";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "—";
  if (typeof v === "object") {
    if ("extra" in v) return formatYears(v as YearValue) || "—";
    return "a cover image";
  }
  return String(v);
}

function editText(v: ProposedValue): string {
  if (v == null) return "";
  if (Array.isArray(v)) return v.join(" ");
  if (typeof v === "object") return "extra" in v ? formatYears(v as YearValue) : "";
  return String(v);
}

async function api<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, init);
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) return { ok: false, error: data.error ?? `Something went wrong (${res.status}).` };
    return { ok: true, data };
  } catch {
    return { ok: false, error: "Could not reach the server." };
  }
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export function AdminEnrichView() {
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const r = await api<Dashboard>("/api/admin/enrich");
    if (r.ok) {
      setDash(r.data);
      setError(null);
    } else setError(r.error);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the dashboard once on open
    void refresh();
  }, [refresh]);

  if (error && !dash) return <p role="alert" className="text-sm text-accent-pink">{error}</p>;
  if (!dash) return <p className="text-sm text-muted">Loading…</p>;

  if (runId) return <RunReview key={runId} runId={runId} onBack={() => { setRunId(null); void refresh(); }} />;

  return (
    <div className="flex flex-col gap-6">
      {!dash.ready && (
        <p role="alert" className="card p-3 text-sm text-accent-pink">
          This is not set up yet: run <code>prisma/enrichment.sql</code> against the database first (it only adds tables).
        </p>
      )}
      <Providers providers={dash.providers} />
      {dash.ready && (
        <>
          <StartRun onStarted={(id) => setRunId(id)} />
          <Status dash={dash} onOpen={setRunId} onToggled={refresh} />
        </>
      )}
    </div>
  );
}

function Providers({ providers }: { providers: Dashboard["providers"] }) {
  return (
    <section className="card p-4 flex flex-col gap-2" aria-label="Sources">
      <h2 className="font-semibold">Sources</h2>
      <ul className="flex flex-col gap-1 text-sm">
        {providers.map((p) => (
          <li key={p.id} className="flex flex-wrap gap-x-2">
            <span aria-hidden="true">{p.ready ? "✓" : "○"}</span>
            <span className={p.ready ? "" : "text-muted"}>{p.label}</span>
            {!p.ready && <span className="text-xs text-muted">not set up: needs {p.needs}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function StartRun({ onStarted }: { onStarted: (runId: string) => void }) {
  const [scope, setScope] = useState<Scope>("missing-only");
  const [playlists, setPlaylists] = useState<{ id: string; name: string }[]>([]);
  const [playlistId, setPlaylistId] = useState("");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ id: string; artist: string; title: string }[]>([]);
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (scope !== "playlist" || playlists.length) return;
    void api<{ id: string; name: string }[]>("/api/playlists").then((r) => r.ok && setPlaylists(r.data.map((p) => ({ id: p.id, name: p.name }))));
  }, [scope, playlists.length]);

  useEffect(() => {
    if (scope !== "selected" || query.trim().length < 2) return;
    const t = setTimeout(() => {
      void api<{ rows: { id: string; artist: string; title: string }[] }>(`/api/admin/music?q=${encodeURIComponent(query.trim())}&pageSize=10`).then((r) => r.ok && setFound(r.data.rows));
    }, 250);
    return () => clearTimeout(t);
  }, [scope, query]);

  async function start() {
    setBusy(true);
    setProblem(null);
    const body = scope === "playlist" ? { scope, playlistId, dryRun: true } : scope === "selected" ? { scope, trackIds: [...picked.keys()], dryRun: true } : { scope, dryRun: true };
    const r = await api<{ runId: string; queued: number }>("/api/admin/enrich", json("POST", body));
    setBusy(false);
    if (!r.ok) return setProblem(r.error);
    onStarted(r.data.runId);
  }

  const canStart = scope === "playlist" ? playlistId !== "" : scope === "selected" ? picked.size > 0 : true;
  return (
    <section className="card p-4 flex flex-col gap-3" aria-label="Start a run">
      <h2 className="font-semibold">Start a dry run</h2>
      <p className="text-xs text-muted">A dry run looks everything up and shows what it would change. Nothing is saved to your songs until you apply it.</p>
      <label className="flex flex-col gap-1 text-sm">
        Which songs
        <select value={scope} onChange={(e) => setScope(e.target.value as Scope)} className="min-h-11 rounded-lg bg-surface-raised px-3">
          <option value="missing-only">Only songs with something missing</option>
          <option value="all">Every song in the library</option>
          <option value="playlist">One playlist</option>
          <option value="selected">Songs I pick</option>
        </select>
      </label>
      {scope === "playlist" && (
        <label className="flex flex-col gap-1 text-sm">
          Playlist
          <select value={playlistId} onChange={(e) => setPlaylistId(e.target.value)} className="min-h-11 rounded-lg bg-surface-raised px-3">
            <option value="">Choose a playlist…</option>
            {playlists.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </label>
      )}
      {scope === "selected" && (
        <div className="flex flex-col gap-2">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search for a song or artist" aria-label="Search songs" className="min-h-11 rounded-lg bg-surface-raised px-3 text-sm" />
          <ul className="flex flex-col text-sm">
            {found.map((s) => (
              <li key={s.id}>
                <label className="flex min-h-10 items-center gap-2">
                  <input type="checkbox" checked={picked.has(s.id)} onChange={(e) => setPicked((m) => { const n = new Map(m); if (e.target.checked) n.set(s.id, `${s.artist} – ${s.title}`); else n.delete(s.id); return n; })} />
                  {s.artist} – {s.title}
                </label>
              </li>
            ))}
          </ul>
          {picked.size > 0 && <p className="text-xs text-muted">{picked.size} chosen: {[...picked.values()].slice(0, 5).join("; ")}{picked.size > 5 ? "…" : ""}</p>}
        </div>
      )}
      <div className="flex items-center gap-3">
        <Button variant="primary" onClick={start} disabled={busy || !canStart}>{busy ? "Starting…" : "Start dry run"}</Button>
        {problem && <span role="alert" className="text-sm text-accent-pink">{problem}</span>}
      </div>
    </section>
  );
}

function Status({ dash, onOpen, onToggled }: { dash: Dashboard; onOpen: (id: string) => void; onToggled: () => void }) {
  const c = dash.counts;
  const [saving, setSaving] = useState(false);
  async function toggle(on: boolean) {
    setSaving(true);
    await api("/api/admin/enrich/settings", json("PUT", { autoEnrichNewUploads: on }));
    setSaving(false);
    onToggled();
  }
  return (
    <section className="card p-4 flex flex-col gap-3" aria-label="Status">
      <h2 className="font-semibold">Status</h2>
      {c && (
        <dl className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-sm">
          {([["Queued", c.queued], ["Running", c.running], ["Matched", c.matched], ["Could not match", c.unmatched], ["Errors", c.errors]] as const).map(([k, v]) => (
            <div key={k} className="flex flex-col"><dt className="text-xs text-muted">{k}</dt><dd className="text-lg font-semibold">{v.toLocaleString("en-US")}</dd></div>
          ))}
        </dl>
      )}
      {dash.hitRates && dash.hitRates.length > 0 && (
        <div className="text-sm">
          <h3 className="text-xs text-muted">How often each source found something (last 500 songs)</h3>
          <ul>{dash.hitRates.map((h) => <li key={h.source}>{SOURCE_LABEL[h.source] ?? h.source}: {Math.round(h.rate * 100)}% ({h.hit} of {h.ran})</li>)}</ul>
        </div>
      )}
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={dash.autoEnrich === true} disabled={saving} onChange={(e) => void toggle(e.target.checked)} />
        Auto-enrich new uploads (fills only what is missing, never reviews: off by default)
      </label>
      {dash.runs && dash.runs.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-xs text-muted">Recent runs</h3>
          <ul className="flex flex-col">
            {dash.runs.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => onOpen(r.id)} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-2 text-left text-sm hover:bg-surface-raised">
                  <span>{new Date(r.createdAt).toLocaleString()} · {r.kind === "auto" ? "automatic" : r.scope?.scope ?? "manual"}</span>
                  <span className="text-xs text-muted">{r.revertedAt ? "reverted" : r.appliedAt ? "applied" : r.dryRun ? `dry run: ${r.status}` : r.status}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function RunReview({ runId, onBack }: { runId: string; onBack: () => void }) {
  const [tab, setTab] = useState<Tab>("high");
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmApply, setConfirmApply] = useState(false);
  const [busy, setBusy] = useState(false);
  const tabRef = useRef(tab);
  const pageRef = useRef(page);
  useEffect(() => { tabRef.current = tab; pageRef.current = page; });

  const load = useCallback(async () => {
    const t = tabRef.current;
    const q = new URLSearchParams({ page: String(pageRef.current), pageSize: "25" });
    if (t === "high" || t === "medium" || t === "low") q.set("group", t);
    else q.set("status", t);
    const r = await api<Detail>(`/api/admin/enrich/${runId}?${q}`);
    if (r.ok) setDetail(r.data);
    else setProblem(r.error);
    return r.ok ? r.data : null;
  }, [runId]);

  useEffect(() => {
    void load();
  }, [load, tab, page]);

  // While songs are still being looked up, keep the job moving and refresh the numbers.
  const working = detail != null && detail.summary.pending > 0;
  useEffect(() => {
    if (!working) return;
    let stop = false;
    (async () => {
      while (!stop) {
        const drained = await api<{ processed: number; retrying: number }>("/api/admin/enrich/run", { method: "POST" });
        if (stop) break;
        const d = await load();
        if (!d || d.summary.pending === 0) break;
        // Songs waiting out a busy source's back-off need no hammering: look again in a few seconds.
        const idle = !drained.ok || drained.data.processed + drained.data.retrying === 0;
        await new Promise((r) => setTimeout(r, idle ? 5000 : 1000));
      }
    })();
    return () => { stop = true; };
  }, [working, load]);

  async function decide(action: "approve-high" | "approve" | "skip", itemIds?: string[]) {
    setBusy(true);
    // On a confidence tab, a decision covers the fields of that group only (what the row shows).
    const group = tabRef.current === "high" || tabRef.current === "medium" || tabRef.current === "low" ? tabRef.current : undefined;
    const r = await api<{ changed: number }>(`/api/admin/enrich/${runId}`, json("PATCH", { action, itemIds, group }));
    setBusy(false);
    if (!r.ok) return setProblem(r.error);
    setProblem(null);
    setMessage(`${r.data.changed} change${r.data.changed === 1 ? "" : "s"} ${action === "skip" ? "skipped" : "approved"}.`);
    setSelected(new Set());
    await load();
  }

  async function edit(itemId: string, field: string, value: string): Promise<string | null> {
    const r = await api(`/api/admin/enrich/${runId}`, json("PATCH", { edit: { itemId, field, value } }));
    if (!r.ok) return r.error;
    await load();
    return null;
  }

  async function apply() {
    setBusy(true);
    const r = await api<{ songs: number; fields: number; skipped: unknown[] }>(`/api/admin/enrich/${runId}/apply`, json("POST", {}));
    setBusy(false);
    setConfirmApply(false);
    if (!r.ok) return setProblem(r.error);
    setProblem(null);
    setMessage(`Applied: ${r.data.fields} fields on ${r.data.songs} songs.${r.data.skipped.length ? ` ${r.data.skipped.length} left alone because they were filled in meanwhile.` : ""}`);
    await load();
  }

  async function revert() {
    if (!window.confirm("Put back every value this run changed? Anything a person has edited since stays as it is.")) return;
    setBusy(true);
    const r = await api<{ reverted: number; skipped: unknown[] }>(`/api/admin/enrich/${runId}/revert`, json("POST", {}));
    setBusy(false);
    if (!r.ok) return setProblem(r.error);
    setProblem(null);
    setMessage(`Reverted ${r.data.reverted} fields.${r.data.skipped.length ? ` ${r.data.skipped.length} were changed since and left as they are.` : ""}`);
    await load();
  }

  if (!detail) return <p className="text-sm text-muted">{problem ?? "Loading…"}</p>;
  const s = detail.summary;
  const run = detail.run;
  const applied = run.appliedAt != null;
  const reverted = run.revertedAt != null;
  // The server refuses with a clear message once the 30 days of undo information have passed.
  const canRevert = applied && !reverted;
  const tabs: { id: Tab; label: string; n: number }[] = [
    { id: "high", label: "High confidence", n: s.groups.high },
    { id: "medium", label: "Medium: please check", n: s.groups.medium },
    { id: "low", label: "Low: skipped", n: s.groups.low },
    { id: "unmatched", label: "Could not match", n: s.unmatched },
    { id: "error", label: "Errors", n: s.errors },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={onBack}>← All runs</Button>
        <span className="text-sm text-muted">{new Date(run.createdAt).toLocaleString()} · {run.dryRun && !applied ? "dry run, nothing saved yet" : applied ? "applied" : run.status}</span>
      </div>

      <section className="card p-4 flex flex-col gap-2" aria-label="Summary">
        <h2 className="font-semibold">Summary</h2>
        <p className="text-sm">
          {s.songs} songs · {s.matched} matched · {s.unmatched} could not be matched · {s.errors} errors{s.pending > 0 ? ` · ${s.pending} still being looked up…` : ""}
        </p>
        <p className="text-sm">
          {applied ? `${s.fieldsApplied} fields were written.` : `${s.fieldsApproved} fields approved and ready to write.`} {s.groups.high} high, {s.groups.medium} medium, {s.groups.low} low confidence.
        </p>
        {message && <p role="status" className="text-sm text-accent-teal">{message}</p>}
        {problem && <p role="alert" className="text-sm text-accent-pink">{problem}</p>}
        <div className="flex flex-wrap gap-2">
          {!reverted && (
            <>
              <Button variant="secondary" disabled={busy || s.pending > 0} onClick={() => void decide("approve-high")}>Approve all high</Button>
              <Button variant="primary" disabled={busy || s.pending > 0 || s.fieldsApproved === 0} onClick={() => setConfirmApply(true)}>Apply {s.fieldsApproved} approved</Button>
            </>
          )}
          {canRevert && <Button variant="secondary" disabled={busy} onClick={() => void revert()}>Revert this run</Button>}
        </div>
        {confirmApply && (
          <div role="alertdialog" aria-label="Apply" className="rounded-lg border border-border-subtle p-3 flex flex-col gap-2 text-sm">
            <p>Write {s.fieldsApproved} approved fields to your songs? Only fields that are still empty are filled, existing values and the genre are left alone, and you can revert this run for 30 days.</p>
            <div className="flex gap-2">
              <Button variant="primary" disabled={busy} onClick={() => void apply()}>Write them</Button>
              <Button variant="ghost" disabled={busy} onClick={() => setConfirmApply(false)}>Cancel</Button>
            </div>
          </div>
        )}
        {reverted && <p className="text-sm text-muted">This run was reverted.</p>}
      </section>

      <div role="tablist" className="flex flex-wrap gap-1">
        {tabs.map((t) => (
          <button key={t.id} role="tab" type="button" aria-selected={tab === t.id} onClick={() => { setTab(t.id); setPage(1); setSelected(new Set()); }}
            className={`min-h-11 rounded-full px-4 text-sm ${tab === t.id ? "bg-accent text-background font-semibold" : "bg-surface-raised hover:bg-surface-hover"}`}>
            {t.label} ({t.n})
          </button>
        ))}
      </div>

      {(tab === "high" || tab === "medium" || tab === "low") && detail.items.length > 0 && !applied && (
        <div className="flex flex-wrap gap-2 items-center text-sm">
          <Button variant="secondary" disabled={busy || selected.size === 0} onClick={() => void decide("approve", [...selected])}>Approve selected ({selected.size})</Button>
          <Button variant="ghost" disabled={busy || selected.size === 0} onClick={() => void decide("skip", [...selected])}>Skip selected</Button>
          <Button variant="ghost" onClick={() => setSelected(new Set(detail.items.map((i) => i.id)))}>Select this page</Button>
        </div>
      )}

      <ul className="flex flex-col gap-3">
        {detail.items.length === 0 && <li className="text-sm text-muted">{s.pending > 0 ? "Still looking…" : "Nothing here."}</li>}
        {detail.items.map((item) => (
          <ItemCard key={item.id} item={tab === "high" || tab === "medium" || tab === "low" ? { ...item, proposals: item.proposals.filter((p) => p.group === tab) } : item} tab={tab} locked={applied || reverted} checked={selected.has(item.id)}
            onCheck={(on) => setSelected((cur) => { const n = new Set(cur); if (on) n.add(item.id); else n.delete(item.id); return n; })}
            onDecide={(action) => void decide(action, [item.id])} onEdit={(field, value) => edit(item.id, field, value)} />
        ))}
      </ul>

      {detail.pages > 1 && (
        <div className="flex items-center gap-3 text-sm">
          <Button variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span>Page {detail.page} of {detail.pages}</span>
          <Button variant="ghost" disabled={page >= detail.pages} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}

function ItemCard({ item, tab, locked, checked, onCheck, onDecide, onEdit }: {
  item: Item; tab: Tab; locked: boolean; checked: boolean;
  onCheck: (on: boolean) => void; onDecide: (a: "approve" | "skip") => void; onEdit: (field: string, value: string) => Promise<string | null>;
}) {
  const reviewable = tab === "high" || tab === "medium" || tab === "low";
  return (
    <li className="card p-3 flex flex-col gap-2">
      <div className="flex items-start gap-3">
        {reviewable && !locked && <input type="checkbox" aria-label={`Select ${item.label}`} checked={checked} onChange={(e) => onCheck(e.target.checked)} className="mt-1" />}
        {item.preview && (
          // A small data address made by the server for this screen only: nothing to optimise.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.preview} alt="Proposed cover" width={48} height={48} className="rounded" />
        )}
        <div className="min-w-0 flex-1">
          <p className="font-semibold break-words">{item.label}</p>
          <p className="text-xs text-muted">
            {item.matchConfidence != null ? `match ${Math.round(item.matchConfidence * 100)}% · ` : ""}
            tried: {item.sources.filter((x) => x.ran).map((x) => `${SOURCE_LABEL[x.source] ?? x.source}${x.hit ? " ✓" : ""}`).join(", ") || "nothing"}
          </p>
          {item.lastError && <p className="text-xs text-accent-pink">{item.lastError}</p>}
        </div>
        {reviewable && !locked && (
          <div className="flex gap-1">
            <Button variant="ghost" className="!min-h-9 !px-3" onClick={() => onDecide("approve")}>Approve</Button>
            <Button variant="ghost" className="!min-h-9 !px-3" onClick={() => onDecide("skip")}>Skip</Button>
          </div>
        )}
      </div>
      {item.proposals.length > 0 && (
        <table className="w-full text-sm">
          <thead className="text-xs text-muted text-left"><tr><th className="font-normal">Field</th><th className="font-normal">Now</th><th className="font-normal">Proposed</th><th className="font-normal">From</th><th className="font-normal"> </th></tr></thead>
          <tbody>
            {item.proposals.map((p) => (
              <ProposalRow key={p.field} p={p} locked={locked} onEdit={(v) => onEdit(p.field, v)} />
            ))}
          </tbody>
        </table>
      )}
      {tab === "unmatched" && !locked && <ManualEntry onEdit={onEdit} />}
    </li>
  );
}

function ProposalRow({ p, locked, onEdit }: { p: FieldProposal; locked: boolean; onEdit: (value: string) => Promise<string | null> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const canEdit = EDITABLE.has(p.field) && !locked && !p.applied;
  return (
    <tr className="align-top border-t border-border-subtle">
      <td className="py-1 pr-2">{FIELD_LABEL[p.field] ?? p.field}</td>
      <td className="py-1 pr-2 text-muted break-words">{showValue(p.current)}</td>
      <td className="py-1 pr-2 break-words">
        {editing ? (
          <span className="flex flex-col gap-1">
            <input value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={`New ${FIELD_LABEL[p.field]}`} className="min-h-9 rounded bg-surface-raised px-2" />
            <span className="flex gap-1">
              <Button variant="secondary" className="!min-h-8 !px-3" onClick={async () => { const e = await onEdit(draft); if (e) setErr(e); else setEditing(false); }}>Save</Button>
              <Button variant="ghost" className="!min-h-8 !px-3" onClick={() => setEditing(false)}>Cancel</Button>
            </span>
            {err && <span role="alert" className="text-xs text-accent-pink">{err}</span>}
          </span>
        ) : (
          <>
            {p.field === "cover" ? "a cover image" : showValue(p.proposed)}
            {p.note && <span className="block text-xs text-muted">{p.note}</span>}
            <span className="block text-xs text-muted">{p.applied ? "written" : p.decision === "approved" ? "approved" : p.decision === "skipped" ? "skipped" : "to review"}</span>
          </>
        )}
      </td>
      <td className="py-1 pr-2 text-xs text-muted">{SOURCE_LABEL[p.source] ?? p.source} · {Math.round(p.confidence * 100)}%</td>
      <td className="py-1">{canEdit && !editing && <button type="button" className="text-xs underline text-muted" onClick={() => { setDraft(editText(p.proposed)); setErr(null); setEditing(true); }}>Edit</button>}</td>
    </tr>
  );
}

/** For a song nothing matched: the admin types what is true. Nothing is invented; this is the only way a value gets in for it. */
function ManualEntry({ onEdit }: { onEdit: (field: string, value: string) => Promise<string | null> }) {
  const [field, setField] = useState("album");
  const [value, setValue] = useState("");
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <select value={field} onChange={(e) => setField(e.target.value)} aria-label="Field" className="min-h-9 rounded bg-surface-raised px-2">
        {[...EDITABLE].map((f) => <option key={f} value={f}>{FIELD_LABEL[f]}</option>)}
      </select>
      <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="Type the value" aria-label="Value" className="min-h-9 flex-1 rounded bg-surface-raised px-2" />
      <Button variant="secondary" className="!min-h-9 !px-3" onClick={async () => { const e = await onEdit(field, value); if (e) setErr(e); else { setErr(null); setValue(""); } }}>Add</Button>
      {err && <span role="alert" className="text-xs text-accent-pink w-full">{err}</span>}
    </div>
  );
}
