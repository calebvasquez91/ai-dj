// Shared shaping logic between the track Route Handlers — keeps the
// Prisma-row -> client-JSON mapping (and the storage-backend-dependent
// sourceUrl) in one place instead of duplicated across GET/POST/PATCH.
import type { Track as PrismaTrack } from "@/generated/prisma/client";
import type { Track } from "@/types/music";
import type { TrackAnalysis } from "@/lib/audio-analysis";
import type { SerializedLyricalFingerprint } from "@/lib/lyrics";
import { getStorageBackend } from "@/lib/storage";
import { handSetFields, holdsNoMeasurement, tempoKeySourcesOf } from "@/lib/songTempoKey";
import { coverFields, type CoverMap } from "@/lib/enrich/coverMap";

export type TrackApiResponse = Track & {
  analysis: TrackAnalysis | null;
  /** null means "not looked up yet" — an empty-but-present fingerprint means "looked up, nothing found," so the client knows not to retry. */
  lyricalFingerprint: SerializedLyricalFingerprint | null;
};

export function trackSourceUrl(track: Pick<PrismaTrack, "id" | "storageKey">): string {
  return getStorageBackend() === "local" ? `/api/tracks/${track.id}/audio` : track.storageKey;
}

function isPlayPreference(value: string | null | undefined): value is "must" | "do-not" {
  return value === "must" || value === "do-not";
}

/**
 * What one person keeps for themselves on a shared song (TrackUserData): their must / do-not-play mark and their own hot cues. The
 * Track row's own copies of these two columns are from before the library was shared and are not read any more.
 */
export type UserTrackData = { playPreference?: string | null; hotCueOverridesJson?: string | null };

function parseHotCues(json: string | null | undefined): Track["hotCueOverrides"] {
  return json ? JSON.parse(json) : undefined;
}

export function toTrackApiResponse(track: PrismaTrack, userData?: UserTrackData, covers?: CoverMap): TrackApiResponse {
  // A tempo set by hand on a song nobody has played yet is not an analysis: the player still has to measure everything else (the hand-set value
  // reaches it in handSet). The same goes for a song whose only saved analysis is the empty stand-in of a failed one.
  const neverMeasured = handSetFields(track.bpmSource).tempo && holdsNoMeasurement(track);
  const analysis: TrackAnalysis | null =
    track.bpm == null || neverMeasured
      ? null
      : {
          bpm: track.bpm,
          bpmConfidence: track.bpmConfidence ?? 0,
          beatGridOffsetSec: track.beatGridOffsetSec ?? 0,
          energyOnsetSec: track.energyOnsetSec ?? 0,
          key: track.key,
          keyConfidence: track.keyConfidence ?? 0,
          camelotKey: track.camelotKey,
          breakdownAtSec: track.breakdownAtSec,
          dropAtSec: track.dropAtSec,
          buildDropPairs: track.buildDropPairsJson ? JSON.parse(track.buildDropPairsJson) : [],
          waveformPeaks: track.waveformPeaksJson ? JSON.parse(track.waveformPeaksJson) : [],
          fallback: false,
        };

  const lyricalFingerprint: SerializedLyricalFingerprint | null = track.lyricalFingerprintJson
    ? JSON.parse(track.lyricalFingerprintJson)
    : null;

  const base = {
    id: track.id,
    title: track.title,
    artist: track.artist,
    durationSec: track.durationSec,
    addedAt: track.createdAt.getTime(),
    thumbnailUrl: track.thumbnailUrl ?? undefined,
    ...coverFields(track.id, covers),
    playPreference: isPlayPreference(userData?.playPreference) ? userData?.playPreference : undefined,
    hotCueOverrides: parseHotCues(userData?.hotCueOverridesJson),
    tags: track.tagsJson ? JSON.parse(track.tagsJson) : undefined,
    ...tempoKeySourcesOf(track),
    analysis,
    lyricalFingerprint,
  };

  if (track.source === "youtube") {
    // No sourceUrl — there's no fetchable audio buffer for a YouTube video,
    // only the id the IFrame Player API plays directly. `analysis` (in
    // `base`) still flows through as-is when bpm is set — a metadata
    // lookup or manual tap populates the same bpm/bpmConfidence columns a
    // local track's real analysis does, so no branch is needed for it here.
    const bpmSource = track.bpmSource === "metadata" || track.bpmSource === "tap" ? track.bpmSource : undefined;
    return { ...base, source: "youtube", youtubeVideoId: track.storageKey, bpmSource };
  }

  return { ...base, source: "local", sourceUrl: trackSourceUrl(track) };
}

/**
 * Columns a playlist's embedded track actually needs. The heavy ones
 * (waveformPeaksJson, lyricalFingerprintJson, buildDropPairsJson) are omitted
 * at the query level — the client already has every track's analysis from
 * GET /api/tracks (store.trackAnalysis), so shipping it again inside every
 * playlist row was ~2MB of duplicate JSON for a modest library.
 */
export const PLAYLIST_TRACK_OMIT = {
  waveformPeaksJson: true,
  lyricalFingerprintJson: true,
  buildDropPairsJson: true,
} as const;

export type PlaylistTrackRow = Omit<PrismaTrack, keyof typeof PLAYLIST_TRACK_OMIT>;

/** The same Track shape as toTrackApiResponse, minus the analysis/lyricalFingerprint extras (not part of the client's Track type). */
export function toTrackSummary(track: PlaylistTrackRow, userData?: UserTrackData, covers?: CoverMap): Track {
  const base = {
    id: track.id,
    title: track.title,
    artist: track.artist,
    durationSec: track.durationSec,
    addedAt: track.createdAt.getTime(),
    thumbnailUrl: track.thumbnailUrl ?? undefined,
    ...coverFields(track.id, covers),
    playPreference: isPlayPreference(userData?.playPreference) ? userData?.playPreference : undefined,
    hotCueOverrides: parseHotCues(userData?.hotCueOverridesJson),
    tags: track.tagsJson ? JSON.parse(track.tagsJson) : undefined,
    ...tempoKeySourcesOf(track),
  };
  if (track.source === "youtube") {
    const bpmSource = track.bpmSource === "metadata" || track.bpmSource === "tap" ? track.bpmSource : undefined;
    return { ...base, source: "youtube", youtubeVideoId: track.storageKey, bpmSource };
  }
  return { ...base, source: "local", sourceUrl: trackSourceUrl(track) };
}
