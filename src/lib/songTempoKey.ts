/**
 * Which tempo and key a song is mixed with, given what its file's tags say, what the app measured and what the admin set by hand. A leaf module (only
 * tempo and key arithmetic) so the server, the player and the admin's Music catalog all decide it the same way.
 */
import { trustedCamelot } from "@/lib/camelot";
import { MIN_TEMPO_CONFIDENCE, MIN_TEMPO_CONFIDENCE_FOR_TRUST, sameTempo } from "@/lib/tempoRatio";
import type { FileTags, HandSet } from "@/types/music";

/** How far a tagged tempo or key is trusted: above every bar the mixing sets, short of certainty. */
export const FILE_TAG_CONFIDENCE = 0.9;
/** A value the admin set by hand. */
export const HAND_SET_CONFIDENCE = 1;
/** A tagged tempo under this may be counted at half speed (64 for a 128 song, as DJ pools often do), or the song may simply be that slow. */
export const HALF_TIME_TAG_BELOW = 80;

// Track.bpmSource values that mark what the admin set by hand (Music catalog). The app's own re-analysis leaves those alone.
/** Both the tempo and the key. */
export const MANUAL_BPM_SOURCE = "manual";
export const MANUAL_TEMPO_SOURCE = "manual-tempo";
export const MANUAL_KEY_SOURCE = "manual-key";

export function handSetFields(bpmSource: string | null | undefined): { tempo: boolean; key: boolean } {
  const both = bpmSource === MANUAL_BPM_SOURCE;
  return { tempo: both || bpmSource === MANUAL_TEMPO_SOURCE, key: both || bpmSource === MANUAL_KEY_SOURCE };
}

/** The marker to store after a hand edit of the tempo and/or the key, keeping what was already set by hand. */
export function manualSourceFor(previous: string | null | undefined, edit: { tempo: boolean; key: boolean }): string {
  const was = handSetFields(previous);
  const tempo = was.tempo || edit.tempo;
  const key = was.key || edit.key;
  return tempo && key ? MANUAL_BPM_SOURCE : tempo ? MANUAL_TEMPO_SOURCE : MANUAL_KEY_SOURCE;
}

/**
 * True when a local song's stored columns hold nothing the app measured: no analysis yet, or only the empty stand-in a failed one used to save (no
 * waveform, the beat anchor at zero). A hand-set value may sit beside it. A YouTube video never has a waveform, so this says nothing about one.
 */
export function holdsNoMeasurement(row: { source: string; waveformPeaksJson?: string | null; beatGridOffsetSec?: number | null }): boolean {
  return row.source === "local" && (!row.waveformPeaksJson || row.waveformPeaksJson === "[]") && !row.beatGridOffsetSec;
}

// DJ pool tempo-change edits name both tempos ("120-104 Transition", "Segue 103-111") and carry only one BPM tag.
const TEMPO_CHANGE_WORDS = /transition|segue|wordplay|switch|break|bpm/i;
const NUMBER_PAIR = /(?<![\d.])(\d{2,3})\s*(?:-|–|—|>|→|\bto\b)\s*(\d{2,3})(?![\d.])/gi;
const PAIR_MIN_BPM = 50;
const PAIR_MAX_BPM = 220;

/** True when a title says the song changes tempo, so no single BPM describes it. */
export function titleNamesTwoTempos(title: string): boolean {
  if (!TEMPO_CHANGE_WORDS.test(title)) return false;
  return [...title.matchAll(NUMBER_PAIR)].some((m) => {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a !== b && [a, b].every((n) => n >= PAIR_MIN_BPM && n <= PAIR_MAX_BPM);
  });
}

/** The columns of a song that decide its tempo and key. */
export interface TempoKeyColumns {
  title: string;
  bpm: number | null;
  key: string | null;
  camelotKey: string | null;
  bpmSource: string | null;
  tagBpm: number | null;
  tagKey: string | null;
  tagCamelotKey: string | null;
}

export interface TempoKeySources {
  fileTags?: FileTags;
  handSet?: HandSet;
}

/** What lies over a song's measurement: its file tags, and what the admin set by hand, which replaces the tag for that field only. */
export function tempoKeySourcesOf(song: TempoKeyColumns): TempoKeySources {
  const hand = handSetFields(song.bpmSource);
  const fileTags: FileTags = {
    ...(!hand.tempo && song.tagBpm != null && !titleNamesTwoTempos(song.title) ? { bpm: song.tagBpm } : {}),
    ...(!hand.key && song.tagCamelotKey ? { key: song.tagKey ?? undefined, camelotKey: song.tagCamelotKey } : {}),
  };
  const handSet: HandSet = {
    ...(hand.tempo && song.bpm != null ? { bpm: song.bpm } : {}),
    // A key the admin cleared stays cleared.
    ...(hand.key ? { key: song.key, camelotKey: song.camelotKey } : {}),
  };
  return {
    ...(Object.keys(fileTags).length > 0 ? { fileTags } : {}),
    ...(Object.keys(handSet).length > 0 ? { handSet } : {}),
  };
}

export interface TempoReadingLike {
  bpm: number;
  bpmConfidence: number;
  fallback: boolean;
}

export type TempoChoice = { bpm: number; confidence: number; from: "hand" | "tag" | "measured" };

/** True when a measured tempo says what the tag says: the same tempo, or double a tag that may be counted at half speed. */
function agreesWithTag(measuredBpm: number, tag: number): boolean {
  return sameTempo(measuredBpm, tag) || (tag < HALF_TIME_TAG_BELOW && sameTempo(measuredBpm, tag * 2));
}

/**
 * The tempo to mix with, or null when neither a hand edit nor a tag has a say (the measurement then stands as it is). A trusted measurement that agrees
 * with the tag is kept, trusted as far as the tag: tags are often rounded to whole numbers, and the beat grid was measured from the audio. A measurement
 * at double a half-speed tag agrees too, and is kept so that bars are not counted twice as long.
 */
export function chooseTempo(measured: TempoReadingLike | null, sources: TempoKeySources): TempoChoice | null {
  const hand = sources.handSet?.bpm;
  if (hand != null) return { bpm: hand, confidence: HAND_SET_CONFIDENCE, from: "hand" };
  const tag = sources.fileTags?.bpm;
  if (tag == null) return null;
  if (measured && !measured.fallback && measured.bpmConfidence >= MIN_TEMPO_CONFIDENCE_FOR_TRUST && agreesWithTag(measured.bpm, tag)) {
    return { bpm: measured.bpm, confidence: Math.max(measured.bpmConfidence, FILE_TAG_CONFIDENCE), from: "measured" };
  }
  return { bpm: tag, confidence: FILE_TAG_CONFIDENCE, from: "tag" };
}

/**
 * The tempo to judge how lively a song is by (Create with DJ's and the radio's energy, Home's moods): `bpm`, or null for a slow one that only the file's
 * tag says. That may be a fast song counted at half speed or a truly slow one, and the number cannot tell which, so the song is judged by what else is
 * known. A reading of the audio that agrees with the tag, at its speed or at double, does tell which, even one too unsure to mix by, and is returned.
 * Matching one tempo with another is unaffected: it allows for half and double time.
 */
export function feelTempo(bpm: number | null, sources: TempoKeySources, measured?: TempoReadingLike | null): number | null {
  const tag = sources.fileTags?.bpm;
  if (tag == null || tag >= HALF_TIME_TAG_BELOW || bpm !== tag) return bpm;
  if (measured && !measured.fallback && measured.bpmConfidence >= MIN_TEMPO_CONFIDENCE && agreesWithTag(measured.bpm, tag)) return measured.bpm;
  return null;
}

export type KeyChoice = { key: string | null; camelotKey: string | null; confidence: number; from: "hand" | "tag" };

/** The key to mix with, or null when neither a hand edit nor a tag has a say. */
export function chooseKey(sources: TempoKeySources): KeyChoice | null {
  const hand = sources.handSet;
  if (hand && hand.camelotKey !== undefined) {
    return { key: hand.key ?? null, camelotKey: hand.camelotKey, confidence: hand.camelotKey ? HAND_SET_CONFIDENCE : 0, from: "hand" };
  }
  const tags = sources.fileTags;
  if (!tags?.camelotKey) return null;
  return { key: tags.key ?? null, camelotKey: tags.camelotKey, confidence: FILE_TAG_CONFIDENCE, from: "tag" };
}

/**
 * A stored song's tempo and Camelot key as the player mixes with them, for choices made on the server (Create with DJ). The key is null when the one the
 * player has is not sure enough to mix by.
 */
export function mixedTempoKey(song: TempoKeyColumns & { bpmConfidence: number | null; keyConfidence: number | null }): { bpm: number | null; camelot: string | null } {
  const sources = tempoKeySourcesOf(song);
  const measured = song.bpm == null ? null : { bpm: song.bpm, bpmConfidence: song.bpmConfidence ?? 0, fallback: false };
  const key = chooseKey(sources);
  return {
    bpm: chooseTempo(measured, sources)?.bpm ?? song.bpm,
    camelot: key ? trustedCamelot(key.camelotKey, key.confidence) : trustedCamelot(song.camelotKey, song.keyConfidence),
  };
}
