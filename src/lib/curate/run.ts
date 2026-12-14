/**
 * One curation request, start to finish, with every outside thing (the model, the database, Last.fm) passed in, so the
 * sequence is tested with fakes and the route only wires it to the real ones:
 *   pick out any artist or playlist it names -> read the rest into a spec (the model, else the local reader) -> a clarifying question if it names nothing usable ->
 *   select tracks locally -> plan the energy and order -> let the model refine the order and describe it (checked) ->
 *   if the library is short, suggest similar artists (metadata only).
 * The filtering, scoring and energy math never leave this machine; the model only reads the request and refines the order.
 */
import { finishCuration, refineOrder, selectForCuration, type CurationPreview } from "@/lib/curate/curate";
import { GENRE_TRANSITIONS_ENABLED } from "@/lib/featureFlags";
import { GENRE_FLOW_WEIGHT } from "@/lib/genreTransitions";
import type { DiscoverSuggestion } from "@/lib/curate/discover";
import type { LibraryRow } from "@/lib/djLibrary";
import { dedupeSongs, ownedSongKeys, suggestFromList, type ListSuggestion } from "@/lib/songList";
import { parseRequestLocally, validateSpec, type CurationSpec, type SpecResult } from "@/lib/curate/spec";
import { findMentions, type PlaylistSignal } from "@/lib/curate/mentions";
import type { Track } from "@/types/music";

export const MAX_REQUEST_CHARS = 500;

export interface CurateRequestBody {
  /** The request in the person's words. */
  request?: unknown;
  /** The person's answer to a clarifying question, added to the request. */
  answer?: unknown;
  /** A spec to use as it is (validated again), for "Regenerate": it skips reading the request. */
  spec?: unknown;
  /** Changes which near-equal tracks and orderings come out. */
  seed?: unknown;
  /** True when this device has genre-aware transitions switched on: the order then also clusters same-genre songs. Honoured only while GENRE_TRANSITIONS_ENABLED is on. */
  genreFlow?: unknown;
}

export interface CurateDeps {
  parseWithLlm: (text: string) => Promise<unknown | null>;
  loadLibrary: () => Promise<{ tracks: Track[]; bpmOf: (track: Track) => number | null; /** A track's trusted Camelot key (lib/songTempoKey.ts mixedTempoKey), for the order; absent: keys are ignored. */ camelotOf?: (track: Track) => string | null }>;
  loudnessOf: (trackIds: string[]) => Promise<Map<string, number | null>>;
  /** The playlists that teach what goes together. Absent or failing: songs are picked from the request alone. */
  loadPlaylists?: () => Promise<PlaylistSignal[]>;
  refine: (request: string, preview: CurationPreview) => Promise<unknown | null>;
  discover: (seeds: string[], libraryArtists: string[]) => Promise<DiscoverSuggestion[]>;
  /** The owner's song list, when this person may see suggestions from it (the route passes it for the admin only). Absent: no list suggestions. */
  loadSongList?: () => Promise<LibraryRow[]>;
}

export type CurateResponse =
  | { kind: "clarification"; question: string; notes: string[] }
  | { kind: "preview"; preview: CurationPreview; discover: DiscoverSuggestion[]; /** Songs from the owner's list that fit and are not uploaded; absent when this person has no list. */ fromList?: ListSuggestion[]; usedModel: { spec: boolean; refine: boolean } }
  | { kind: "error"; status: number; error: string };

export async function runCuration(body: CurateRequestBody, deps: CurateDeps): Promise<CurateResponse> {
  const request = typeof body.request === "string" ? body.request.trim() : "";
  const answer = typeof body.answer === "string" ? body.answer.trim() : "";
  const seed = typeof body.seed === "number" && Number.isFinite(body.seed) ? Math.trunc(body.seed) : 0;
  if (body.spec == null && !request) return { kind: "error", status: 400, error: "Say what kind of playlist you want." };
  if (request.length > MAX_REQUEST_CHARS || answer.length > MAX_REQUEST_CHARS) return { kind: "error", status: 400, error: `Keep the request under ${MAX_REQUEST_CHARS} characters.` };
  const text = answer ? `${request}. ${answer}` : request;

  // The library comes first: an artist can only be recognised against the names that are in it.
  const loadPlaylists = async () => {
    try {
      return (await deps.loadPlaylists?.()) ?? [];
    } catch (err) {
      console.error("Create with DJ: playlists left out", err instanceof Error ? err.message : err);
      return [];
    }
  };
  const [{ tracks, bpmOf, camelotOf }, playlists] = await Promise.all([deps.loadLibrary(), loadPlaylists()]);

  let spec: CurationSpec;
  let notes: string[];
  let usedModelForSpec = false;
  if (body.spec != null) {
    const checked = validateSpec(body.spec);
    if (checked.clarification) return { kind: "clarification", question: checked.clarification, notes: checked.notes };
    ({ spec, notes } = checked);
  } else {
    const { rest, ...named } = findMentions(text, tracks, playlists);
    const found = { artists: named.artists, artistOnly: named.artistOnly, excludeArtists: named.excluded, like: named.like ?? undefined };
    // With nothing left but the names, there is nothing for the model to read.
    const raw = rest ? await deps.parseWithLlm(rest) : null;
    // The model's answer is judged without the names: with them added, an empty answer would pass and the rest of the request would be lost.
    const fromModel = raw != null ? validateSpec(raw) : null;
    let result: SpecResult;
    if (fromModel && !fromModel.clarification) {
      result = validateSpec({ ...(raw as object), ...found });
      usedModelForSpec = true;
    } else {
      // The model is off, failed or found nothing usable: the local reader gets a go before the person is asked anything.
      const read = parseRequestLocally(rest);
      // Naming an artist or a playlist is enough on its own.
      const local = named.artists.length > 0 || named.excluded.length > 0 || named.like ? validateSpec({ ...read.spec, ...found }) : read;
      if (local !== read) local.notes.push(...read.notes);
      result = !local.clarification ? local : (fromModel ?? local);
    }
    if (result.clarification) return { kind: "clarification", question: result.clarification, notes: result.notes };
    ({ spec, notes } = result);
  }

  const selection = selectForCuration({ spec, library: tracks, bpmOf, seed, playlists });
  const loudness = await deps.loudnessOf(selection.chosen.map((c) => c.track.id));
  const genreFlowWeight = GENRE_TRANSITIONS_ENABLED && body.genreFlow === true ? GENRE_FLOW_WEIGHT : 0;
  const inputs = { spec, notes, library: tracks, playlists, bpmOf, camelotOf, loudnessOf: (id: string) => loudness.get(id) ?? null, seed, genreFlowWeight };
  let preview = finishCuration(inputs, selection);

  let refined = false;
  if (preview.tracks.length >= 4) {
    const reply = await deps.refine(text || "playlist", preview).catch(() => null);
    if (reply != null) {
      const next = refineOrder(preview, reply);
      refined = next.title !== preview.title || next.description !== preview.description || next.tracks.some((t, i) => t.id !== preview.tracks[i].id);
      preview = next;
    }
  }

  let discover: DiscoverSuggestion[] = [];
  if (preview.shortfall) {
    const artists = [...new Set(preview.tracks.map((t) => t.artist.trim()).filter(Boolean))];
    discover = await deps.discover(artists, tracks.map((t) => t.artist)).catch(() => []);
  }
  // The list suggestions are an extra: whatever goes wrong with them (the loader, the matching, the scoring) leaves them out and never stops the playlist.
  let fromList: ListSuggestion[] | undefined;
  if (deps.loadSongList) {
    try {
      const listRows = await deps.loadSongList();
      if (listRows.length > 0) {
        const songs = dedupeSongs(listRows);
        fromList = suggestFromList({ spec: preview.spec, songs, owned: ownedSongKeys(listRows, songs, tracks), arc: preview.arc, seed });
      }
    } catch (err) {
      console.error("Create with DJ: song list suggestions left out", err instanceof Error ? err.message : err);
    }
  }
  return { kind: "preview", preview, discover, ...(fromList ? { fromList } : {}), usedModel: { spec: usedModelForSpec, refine: refined } };
}
