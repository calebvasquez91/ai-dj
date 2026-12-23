// Shared builders for the enrichment tests (not shipped: only the test files import it).
import { emptyMeta, type LibraryRecord } from "@/lib/enrich/library";
import type { TrackSnapshot } from "@/lib/enrich/types";
import { snapshotOf } from "@/lib/enrich/library";

export function record(over: Partial<LibraryRecord> = {}): LibraryRecord {
  return { id: "t1", title: "Song", artist: "Artist", durationSec: 200, tags: [], genre: "Hip-Hop", genreStatus: "confirmed", bpm: 120, energy: 0.6, meta: null, cover: null, ...over };
}
export function snapshot(over: Partial<LibraryRecord> = {}): TrackSnapshot {
  return snapshotOf(record(over));
}
export { emptyMeta };
