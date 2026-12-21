/**
 * Gathers the evidence for one song, in the order the spec gives: the file's own tags (and its embedded picture); then a fingerprint
 * (AcoustID/Chromaprint) to a MusicBrainz recording; then a MusicBrainz text search; then Discogs as the fallback; the Cover Art Archive for a cover the
 * file does not carry; then Last.fm and MusicBrainz tags, narrowed by Claude Haiku. Every source is injected (so tests run with fakes) and none may
 * throw: a failing source is one log line, and a source that was only busy marks the song as worth another try. Reads and looks up; WRITES NOTHING.
 */
import { HttpError, isTransient } from "@/lib/genre/http";
import type { FingerprintResolver } from "@/lib/genre/fingerprint";
import type { ProviderInput } from "@/lib/genre/types";
import { MEDIUM_MIN, type CoverProposal, type RawTag, type SourceLog, type TrackSnapshot } from "@/lib/enrich/types";
import type { Discogs } from "@/lib/enrich/discogs";
import type { CoverArchive } from "@/lib/enrich/coverArchive";
import type { FileRead } from "@/lib/enrich/fileMeta";
import type { LastFmTags } from "@/lib/enrich/lastFmTags";
import type { MusicBrainzFacts } from "@/lib/enrich/musicbrainzFacts";
import { recordingTags, type MbRecordingJson } from "@/lib/enrich/musicbrainzFacts";
import type { TagLlm } from "@/lib/enrich/tagLlm";
import { CoverError, previewDataUrl, processCover } from "@/lib/enrich/cover";
import { FILE_MBID_CONFIDENCE, gapsOf, EMPTY_EVIDENCE, type Evidence, type MatchFacts, type TagChoice } from "@/lib/enrich/proposal";
import { chooseLocally, sortCandidates } from "@/lib/enrich/tags";

export interface GatherDeps {
  /** Reads the stored file's tags and picture; null for a song with no file. */
  readFile: (() => Promise<FileRead | null>) | null;
  fingerprint: FingerprintResolver | null;
  mb: MusicBrainzFacts | null;
  discogs: Discogs | null;
  lastfm: LastFmTags | null;
  cover: CoverArchive | null;
  llm: TagLlm | null;
  now?: () => number;
}

export interface GatherResult {
  evidence: Evidence;
  sources: SourceLog[];
  /** Sources that failed for a reason that may pass: the song is worth another try. */
  transient: string[];
}

export async function gatherEvidence(snapshot: TrackSnapshot, input: ProviderInput, deps: GatherDeps): Promise<GatherResult> {
  const clock = deps.now ?? Date.now;
  const gaps = new Set(gapsOf(snapshot));
  if (snapshot.meta?.originalYear != null && snapshot.meta.extraYears.length === 0) gaps.add("year");
  const sources: SourceLog[] = [];
  const transient: string[] = [];
  const evidence: Evidence = { ...EMPTY_EVIDENCE, tagCandidates: [] };
  const log = (source: string, ran: boolean, hit: boolean, started: number, note?: string) => sources.push({ source, ran, hit, ms: clock() - started, ...(note ? { note } : {}) });
  const fail = (source: string, err: unknown, started: number) => {
    if (isTransient(err)) transient.push(source);
    log(source, true, false, started, err instanceof HttpError ? err.message : `failed (${err instanceof Error ? err.name : "error"})`);
  };

  // 1. the file's own tags and its embedded picture
  let file: FileRead | null = null;
  {
    const t = clock();
    if (!deps.readFile) log("file-tags", false, false, t, "no audio file");
    else {
      try {
        file = await deps.readFile();
        evidence.file = file?.facts ?? null;
        const found = file != null && (Object.values(file.facts).some((v) => v != null) || file.picture != null);
        log("file-tags", true, found, t, file ? undefined : "the file could not be read");
      } catch (err) {
        fail("file-tags", err, t);
      }
    }
  }

  // The embedded cover first: it is the song's own copy of the art.
  if (gaps.has("cover") && file?.picture) {
    const t = clock();
    try {
      const processed = await processCover(file.picture);
      evidence.cover = { source: "embedded", previewDataUrl: previewDataUrl(processed) };
      log("embedded-cover", true, true, t);
    } catch (err) {
      log("embedded-cover", true, false, t, err instanceof CoverError ? err.message : "the picture could not be read");
    }
  }

  const needsLookup = [...gaps].some((g) => g !== "tags" && g !== "cover") || (gaps.has("cover") && evidence.cover == null) || gaps.has("tags");
  let recording: MbRecordingJson | null = null;
  let match: MatchFacts | null = null;
  const fileFacts = evidence.file;

  if (needsLookup && deps.mb) {
    const mb = deps.mb;
    const wantsAlbum = gaps.has("album") || gaps.has("albumArtist") || gaps.has("trackNumber");
    // 2a. a recording id the file's own tags carry
    if (fileFacts?.recordingMbid) {
      const t = clock();
      try {
        recording = await mb.lookupRecording(fileFacts.recordingMbid);
        if (recording) match = await mb.factsFor(recording, FILE_MBID_CONFIDENCE, "file-tags", { albumDetails: wantsAlbum });
        log("musicbrainz", true, match != null, t, match ? "by the recording id in the file" : "the recording id in the file is not in MusicBrainz");
      } catch (err) {
        fail("musicbrainz", err, t);
      }
    }
    // 2b. a fingerprint
    if (!match && deps.fingerprint) {
      const t = clock();
      try {
        const fp = await deps.fingerprint.resolve(input);
        if (fp.skipped) log("acoustid", false, false, t, fp.note);
        else if (!fp.recordingMbid) log("acoustid", true, false, t, fp.note);
        else {
          recording = await mb.lookupRecording(fp.recordingMbid);
          if (recording) match = await mb.factsFor(recording, Math.min(0.98, fp.score ?? 0.8), "acoustid", { albumDetails: wantsAlbum });
          log("acoustid", true, match != null, t);
        }
      } catch (err) {
        fail("acoustid", err, t);
      }
    }
    // 2c. a text search, with the file's title and artist when the library has none
    if (!match) {
      const t = clock();
      try {
        const title = snapshot.title && snapshot.title.trim() ? snapshot.title : fileFacts?.title ?? snapshot.title;
        const artist = gaps.has("artist") && fileFacts?.artist ? fileFacts.artist : snapshot.artist;
        const best = await mb.searchBest({ title, artist, durationSec: snapshot.durationSec });
        if (best && best.confidence >= MEDIUM_MIN) {
          recording = await mb.lookupRecording(best.recording.id);
          if (recording) match = await mb.factsFor(recording, best.confidence, "musicbrainz", { albumDetails: wantsAlbum });
        }
        log("musicbrainz", true, match != null, t, match ? undefined : best ? `best candidate scored ${best.confidence.toFixed(2)}, below ${MEDIUM_MIN}` : "no recording found");
      } catch (err) {
        fail("musicbrainz", err, t);
      }
    }
    // 3. Discogs, only when MusicBrainz knows nothing
    if (!match && deps.discogs) {
      const t = clock();
      if (!deps.discogs.configured()) log("discogs", false, false, t, "DISCOGS_TOKEN is not set");
      else {
        try {
          match = await deps.discogs.find({ title: snapshot.title, artist: snapshot.artist });
          log("discogs", true, match != null, t, match ? undefined : "no release found");
        } catch (err) {
          fail("discogs", err, t);
        }
      }
    }
  }
  evidence.match = match;

  // 4. the cover from the Cover Art Archive: the original release first
  if (gaps.has("cover") && evidence.cover == null && deps.cover) {
    const ids = { releaseMbid: match?.releaseMbid ?? fileFacts?.releaseMbid ?? null, releaseGroupMbid: match?.releaseGroupMbid ?? fileFacts?.releaseGroupMbid ?? null };
    const t = clock();
    if (!ids.releaseMbid && !ids.releaseGroupMbid) log("cover-art-archive", false, false, t, "no MusicBrainz release to look the cover up by");
    else if ((match?.confidence ?? 0) < MEDIUM_MIN && !fileFacts?.releaseMbid) log("cover-art-archive", false, false, t, "the match is too weak to trust its cover");
    else {
      try {
        const art = await deps.cover.front(ids);
        if (art) {
          const processed = await processCover(art.bytes);
          const proposal: CoverProposal = { source: "coverartarchive", releaseMbid: ids.releaseMbid, releaseGroupMbid: ids.releaseGroupMbid, previewDataUrl: previewDataUrl(processed) };
          evidence.cover = proposal;
        }
        log("cover-art-archive", true, art != null, t, art ? undefined : "no cover for the release");
      } catch (err) {
        if (err instanceof CoverError) log("cover-art-archive", true, false, t, err.message);
        else fail("cover-art-archive", err, t);
      }
    }
  }

  // 5. tags: Last.fm and MusicBrainz candidates, sorted through the taxonomy, then chosen
  if (gaps.has("tags")) {
    const raw: RawTag[] = [];
    if (recording) raw.push(...recordingTags(recording));
    if (deps.lastfm) {
      const t = clock();
      if (!deps.lastfm.configured()) log("lastfm", false, false, t, "LASTFM_API_KEY is not set");
      else {
        try {
          const lf = await deps.lastfm.tags({ title: snapshot.title, artist: snapshot.artist });
          raw.push(...lf);
          log("lastfm", true, lf.length > 0, t, lf.length ? undefined : "Last.fm has no tags for this song");
        } catch (err) {
          fail("lastfm", err, t);
        }
      }
    }
    evidence.tagCandidates = raw;
    const candidates = sortCandidates(raw, { genre: snapshot.genre });
    const audio = { bpm: snapshot.bpm, energy: snapshot.energy };
    if (candidates.moods.length === 0 && candidates.subgenres.length === 0) log("llm", false, false, clock(), "no tag candidates to choose from");
    else {
      let choice: TagChoice | null = null;
      if (deps.llm?.configured()) {
        const t = clock();
        choice = await deps.llm.choose({
          title: snapshot.title, artist: snapshot.artist, album: match?.album ?? snapshot.meta?.album ?? null,
          year: match?.recordingFirstYear ?? snapshot.meta?.originalYear ?? null, genre: snapshot.genre,
          bpm: snapshot.bpm, energy: snapshot.energy, moodCandidates: candidates.moods, subgenreCandidates: candidates.subgenres,
        });
        log("llm", true, choice != null && !choice.unknown, t, choice == null ? "the model call failed; chose locally" : choice.unknown ? "the model answered unknown" : undefined);
      } else log("llm", false, false, clock(), "ANTHROPIC_API_KEY is not set; chose locally");
      evidence.tagChoice = choice ?? { ...chooseLocally(candidates, audio), source: "local" };
    }
  }

  return { evidence, sources, transient };
}
