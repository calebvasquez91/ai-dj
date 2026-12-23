/**
 * Applying approved proposals to the library, and taking them back. The library sits behind a small interface (the database in production, memory
 * in tests) whose patch has NO genre in it: the job cannot write a genre because there is nowhere to put one. Rules kept here:
 *  - a proposal is applied only if its field is STILL a gap when it is applied (somebody may have filled it since the dry run) and not locked,
 *    unless the admin typed the value in the review screen (source "manual"), which is the admin's own decision;
 *  - tags are only ever appended (mergeTags): existing tags are kept as they are, new ones are single lowercase words, capped at 12;
 *  - every written field records where its value came from (meta.fieldSources); a value the admin typed is marked "manual", which locks it
 *    against every later run;
 *  - every change is returned with the old and the new value, which is what the audit log and "Revert this run" are made of;
 *  - revert puts back the old value only if the field still holds the value the job wrote (a later edit by a person is never clobbered).
 */
import { isMissingText } from "@/lib/adminMusic";
import { isLocked, tagCounts } from "@/lib/enrich/proposal";
import { mergeTags } from "@/lib/enrich/tags";
import { isEnrichField, type CoverProposal, type EnrichField, type FieldProposal, type TrackSnapshot, type YearEntry, type YearValue } from "@/lib/enrich/types";

export interface MetaRow {
  album: string | null;
  albumArtist: string | null;
  trackNumber: number | null;
  artistCredit: string | null;
  originalYear: number | null;
  extraYears: YearEntry[];
  yearStatus: string;
  recordingMbid: string | null;
  releaseMbid: string | null;
  releaseGroupMbid: string | null;
  fieldSources: Record<string, string>;
}

export interface CoverRow {
  source: string;
  hash: string;
  url600: string;
  url120: string;
  releaseMbid: string | null;
}

export interface LibraryRecord {
  id: string;
  title: string;
  artist: string;
  durationSec: number;
  tags: string[];
  /** Context only: nothing in this file writes it. */
  genre: string | null;
  genreStatus: string | null;
  bpm: number | null;
  energy: number | null;
  meta: MetaRow | null;
  cover: CoverRow | null;
}

export interface LibraryPatch {
  track?: { title?: string; artist?: string; tags?: string[] };
  meta?: Partial<MetaRow>;
  /** undefined leaves the cover alone; null removes the row. */
  cover?: CoverRow | null;
}

export interface EnrichLibrary {
  load(trackId: string): Promise<LibraryRecord | null>;
  apply(trackId: string, patch: LibraryPatch): Promise<void>;
}

export function snapshotOf(record: LibraryRecord): TrackSnapshot {
  const m = record.meta;
  return {
    id: record.id,
    title: record.title,
    artist: record.artist,
    durationSec: record.durationSec,
    tags: record.tags,
    genre: record.genre,
    genreStatus: record.genreStatus,
    bpm: record.bpm,
    energy: record.energy,
    meta: m && {
      album: m.album, albumArtist: m.albumArtist, trackNumber: m.trackNumber, artistCredit: m.artistCredit,
      originalYear: m.originalYear, extraYears: m.extraYears, yearStatus: m.yearStatus, fieldSources: m.fieldSources,
    },
    cover: record.cover ? { source: record.cover.source, hash: record.cover.hash } : null,
  };
}

/** A stored field value with where it came from, the shape of the audit log's old and new columns. */
export interface Stamped {
  value: unknown;
  source: string | null;
}

export interface Change {
  /** The audit log line's id, once it has been stored. */
  id?: string;
  trackId: string;
  field: EnrichField;
  old: Stamped;
  new: Stamped;
}

export interface Skipped {
  trackId: string;
  field: string;
  reason: string;
}

/** Makes the stored cover (both sizes) from a cover proposal: embedded art is read from the file again, an archive cover is fetched again. */
export type CoverMaker = (proposal: CoverProposal, trackId: string) => Promise<CoverRow>;

export interface ApplyDeps {
  lib: EnrichLibrary;
  makeCover: CoverMaker;
  /**
   * Called with each change BEFORE it is written, so a change is never in the library without its log row (a failure part-way leaves every written
   * change logged and revertable). May return a function that takes the log row back out, called if the write then fails.
   */
  record?: (change: Change) => Promise<void | (() => Promise<void>)>;
}

function valueOf(record: LibraryRecord, field: EnrichField): unknown {
  switch (field) {
    case "title": return record.title;
    case "artist": return record.artist;
    case "tags": return record.tags;
    case "year": return { originalYear: record.meta?.originalYear ?? null, extra: record.meta?.extraYears ?? [], yearStatus: record.meta?.yearStatus ?? "auto" };
    case "cover": return record.cover ? { source: record.cover.source, hash: record.cover.hash } : null;
    default: return record.meta?.[field] ?? null;
  }
}
const sourceOf = (record: LibraryRecord, field: EnrichField) => record.meta?.fieldSources[field] ?? null;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function withSource(record: LibraryRecord, field: EnrichField, source: string | null): Record<string, string> {
  const next = { ...(record.meta?.fieldSources ?? {}) };
  if (source == null) delete next[field];
  else next[field] = source;
  return next;
}

interface Planned {
  change: Change;
  patch: LibraryPatch;
}

/** Works out the change one proposal makes to a song as it is NOW, or why it makes none. Pure apart from making the cover. */
export async function planChange(record: LibraryRecord, proposal: FieldProposal, deps: Pick<ApplyDeps, "makeCover">): Promise<Planned | { skip: string }> {
  const field = proposal.field;
  if (!isEnrichField(field)) return { skip: "not a field the job may write" };
  const manual = proposal.edited === true || proposal.source === "manual";
  const snapshot = snapshotOf(record);
  if (!manual && isLocked(snapshot, field)) return { skip: "locked: set or confirmed by a person" };
  const source = manual ? "manual" : proposal.source;
  const oldStamp = (): Stamped => ({ value: valueOf(record, field), source: sourceOf(record, field) });
  const meta = (m: Partial<MetaRow>): LibraryPatch["meta"] => ({ ...m, fieldSources: withSource(record, field, source) });

  switch (field) {
    case "title":
    case "artist": {
      if (typeof proposal.proposed !== "string" || proposal.proposed.trim() === "") return { skip: "no value" };
      if (!manual && !isMissingText(record[field])) return { skip: "already has a value" };
      const value = proposal.proposed.trim();
      return { change: { trackId: record.id, field, old: oldStamp(), new: { value, source } }, patch: { track: { [field]: value }, meta: meta({}) } };
    }
    case "tags": {
      const wanted = Array.isArray(proposal.proposed) ? (proposal.proposed as string[]) : [];
      const known = new Set(record.tags.map((t) => t.toLowerCase()));
      const { tags, added } = mergeTags(record.tags, wanted.filter((t) => !known.has(String(t).toLowerCase())));
      if (added.length === 0) return { skip: "nothing new to add (already there, or the list is full)" };
      if (!manual) {
        const c = tagCounts(record.tags);
        if (c.moods >= 3 && c.subgenres >= 1) return { skip: "already has its mood and subgenre tags" };
      }
      return { change: { trackId: record.id, field, old: oldStamp(), new: { value: tags, source } }, patch: { track: { tags }, meta: meta({}) } };
    }
    case "album":
    case "albumArtist":
    case "artistCredit": {
      if (typeof proposal.proposed !== "string" || proposal.proposed.trim() === "") return { skip: "no value" };
      if (!manual && record.meta?.[field]) return { skip: "already has a value" };
      const value = proposal.proposed.trim();
      return { change: { trackId: record.id, field, old: oldStamp(), new: { value, source } }, patch: { meta: meta({ [field]: value }) } };
    }
    case "trackNumber": {
      const n = Number(proposal.proposed);
      if (!Number.isInteger(n) || n < 1 || n > 999) return { skip: "not a track number" };
      if (!manual && record.meta?.trackNumber != null) return { skip: "already has a value" };
      return { change: { trackId: record.id, field, old: oldStamp(), new: { value: n, source } }, patch: { meta: meta({ trackNumber: n }) } };
    }
    case "year": {
      const proposed = proposal.proposed as YearValue | null;
      if (!proposed || typeof proposed !== "object") return { skip: "no value" };
      const haveOriginal = record.meta?.originalYear ?? null;
      let value: YearValue;
      if (manual) value = proposed;
      else if (haveOriginal != null) {
        if ((record.meta?.extraYears.length ?? 0) > 0) return { skip: "already has its years" };
        value = { originalYear: haveOriginal, extra: proposed.extra };
      } else value = proposed;
      // A year the admin approved after a look (medium confidence, a conflict) or typed is confirmed: later runs leave it alone.
      const status = manual || proposal.group !== "high" || proposal.note ? "confirmed" : "auto";
      return {
        change: { trackId: record.id, field, old: oldStamp(), new: { value: { originalYear: value.originalYear, extra: value.extra, yearStatus: status }, source } },
        patch: { meta: meta({ originalYear: value.originalYear, extraYears: value.extra, yearStatus: status }) },
      };
    }
    case "cover": {
      if (!manual && record.cover) return { skip: "already has a cover" };
      const proposed = proposal.proposed as CoverProposal | null;
      if (!proposed || typeof proposed !== "object" || !("source" in proposed)) return { skip: "no cover" };
      let row: CoverRow;
      try {
        row = await deps.makeCover(proposed, record.id);
      } catch (err) {
        return { skip: err instanceof Error ? err.message : "the cover could not be made" };
      }
      return {
        change: { trackId: record.id, field, old: oldStamp(), new: { value: { source: row.source, hash: row.hash }, source } },
        patch: { cover: row, meta: meta({}) },
      };
    }
  }
}

export interface ApplyOutcome {
  changes: Change[];
  skipped: Skipped[];
}

/** Thrown by applyProposals when a write fails part-way: what was written (and logged) up to then, and why it stopped. */
export class ApplyInterrupted extends Error {
  constructor(readonly outcome: ApplyOutcome, readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : "The apply stopped part-way.");
  }
}

/** Applies the APPROVED proposals of each song. A proposal that is not approved is left alone. Each song is read fresh before each field. */
export async function applyProposals(deps: ApplyDeps, items: { trackId: string; proposals: FieldProposal[] }[]): Promise<ApplyOutcome> {
  const out: ApplyOutcome = { changes: [], skipped: [] };
  for (const item of items) {
    for (const proposal of item.proposals) {
      if (proposal.decision !== "approved") continue;
      const record = await deps.lib.load(item.trackId);
      if (!record) {
        out.skipped.push({ trackId: item.trackId, field: proposal.field, reason: "the song no longer exists" });
        continue;
      }
      const planned = await planChange(record, proposal, deps);
      if ("skip" in planned) {
        out.skipped.push({ trackId: item.trackId, field: proposal.field, reason: planned.skip });
        continue;
      }
      try {
        const undo = await deps.record?.(planned.change);
        try {
          await deps.lib.apply(item.trackId, planned.patch);
        } catch (err) {
          if (undo) await undo().catch(() => undefined);
          throw err;
        }
      } catch (err) {
        throw new ApplyInterrupted(out, err);
      }
      out.changes.push(planned.change);
    }
  }
  return out;
}

export interface RevertOutcome {
  reverted: Change[];
  skipped: Skipped[];
}

/** Puts back the old values of a run's changes, newest first, where the field still holds what the job wrote. */
export async function revertChanges(lib: EnrichLibrary, changes: readonly Change[]): Promise<RevertOutcome> {
  const out: RevertOutcome = { reverted: [], skipped: [] };
  for (const change of [...changes].reverse()) {
    const record = await lib.load(change.trackId);
    if (!record) {
      out.skipped.push({ trackId: change.trackId, field: change.field, reason: "the song no longer exists" });
      continue;
    }
    if (!same(valueOf(record, change.field), change.new.value)) {
      out.skipped.push({ trackId: change.trackId, field: change.field, reason: "changed since the run: left as it is" });
      continue;
    }
    const oldValue = change.old.value;
    const fieldSources = withSource(record, change.field, change.old.source);
    let patch: LibraryPatch;
    switch (change.field) {
      case "title":
      case "artist":
        patch = { track: { [change.field]: oldValue as string }, meta: { fieldSources } };
        break;
      case "tags":
        patch = { track: { tags: oldValue as string[] }, meta: { fieldSources } };
        break;
      case "year": {
        const v = oldValue as { originalYear: number | null; extra: YearEntry[]; yearStatus: string };
        patch = { meta: { originalYear: v.originalYear, extraYears: v.extra, yearStatus: v.yearStatus, fieldSources } };
        break;
      }
      case "cover":
        // The only cover a run can have written is on a song that had none: removing the row puts that back. (A restored previous row is not kept: covers are only ever filled when absent.)
        patch = { cover: null, meta: { fieldSources } };
        break;
      default:
        patch = { meta: { [change.field]: oldValue as never, fieldSources } };
    }
    await lib.apply(change.trackId, patch);
    out.reverted.push(change);
  }
  return out;
}

export const emptyMeta = (): MetaRow => ({
  album: null, albumArtist: null, trackNumber: null, artistCredit: null, originalYear: null, extraYears: [], yearStatus: "auto",
  recordingMbid: null, releaseMbid: null, releaseGroupMbid: null, fieldSources: {},
});

/** An in-memory library for tests: the genre is carried and handed back untouched, and every write is counted. */
export function createMemoryLibrary(records: LibraryRecord[]): EnrichLibrary & { records: Map<string, LibraryRecord>; writes: number } {
  const map = new Map(records.map((r) => [r.id, structuredClone(r)]));
  const lib = {
    records: map,
    writes: 0,
    async load(id: string) {
      const r = map.get(id);
      return r ? structuredClone(r) : null;
    },
    async apply(id: string, patch: LibraryPatch) {
      const r = map.get(id);
      if (!r) return;
      lib.writes++;
      if (patch.track?.title !== undefined) r.title = patch.track.title;
      if (patch.track?.artist !== undefined) r.artist = patch.track.artist;
      if (patch.track?.tags !== undefined) r.tags = [...patch.track.tags];
      if (patch.meta) r.meta = { ...(r.meta ?? emptyMeta()), ...patch.meta };
      if (patch.cover !== undefined) r.cover = patch.cover;
    },
  };
  return lib;
}
