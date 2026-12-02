// Instrumental twins: when the DJ struggles with a pair (a big tempo gap, clashing keys, or an energy jump), the song that is playing hands over to ITS OWN instrumental first (the
// same song with no vocal, named "(Instrumental)" in the library), the instrumental plays on for a few bars, and then it moves on to the next song. The twin is a song of the same
// tempo and key, so the first step is an easy blend, and the instrumental gives the next change room to happen without a vocal fighting it. Pure: this decides whether and with which
// twin; the deck engine (components/DualDeckStage.tsx) plays it, behind INSTRUMENTAL_BRIDGE_ENABLED and the person's own switch.
import { eligibleTracks } from "@/lib/curate/eligibility";
import { BRIDGE_BARS, bridgeNeed, describeBridgeReason, isInstrumentalTrack, type BridgeReason, type BridgeSide } from "@/lib/instrumentalBridge";
import { splitArtists } from "@/lib/searchResults";
import { bestTempoRatio } from "@/lib/tempoRatio";
import type { Track } from "@/types/music";

/** A twin's tempo has to agree with the playing song's within this fraction (after the octave fold): a different edit or remix of the song is not a twin. */
export const TWIN_TEMPO_TOLERANCE = 0.03;
/** The playing song needs at least this many seconds left for the blend into its twin to happen. */
export const TWIN_MIN_ROOM_SEC = 40;

/** What is left of a title once edit tags, brackets, "instrumental" and punctuation are taken off: the same song under any edit gives the same key. */
export function songKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/\s[-–—]\s*(instrumental|karaoke)\b.*$/g, " ")
    .replace(/\b(instrumental|karaoke)\b/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The artist a song is filed under: the first artist of the credit, so "Justin Bieber ft Nicki Minaj" and "Justin Bieber ft Nicki M" are the same artist. */
export function primaryArtistKey(artist: string): string {
  const first = splitArtists(artist)[0] ?? artist;
  return first.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** The instrumental version of `track` in `library`: the same song and artist, marked as an instrumental, and allowed (not Do-Not-Play, not Halloween). Null when there is none, or when `track` is itself an instrumental. */
export function findInstrumentalTwin(track: Track, library: readonly Track[], instrumentalnessOf?: (track: Track) => number | null): Track | null {
  if (isInstrumentalTrack(track)) return null;
  const key = songKey(track.title);
  const artist = primaryArtistKey(track.artist);
  if (!key || !artist) return null;
  const found: Track[] = [];
  for (const candidate of library) {
    if (candidate.id === track.id) continue;
    if (!isInstrumentalTrack(candidate, instrumentalnessOf?.(candidate))) continue;
    if (songKey(candidate.title) !== key || primaryArtistKey(candidate.artist) !== artist) continue;
    found.push(candidate);
  }
  const allowed = eligibleTracks(found, { explicitPolicy: "any", allowHalloween: false }).tracks;
  if (allowed.length === 0) return null;
  // the one closest in length to the song, as the likeliest to be the same edit
  return allowed.slice().sort((a, b) => Math.abs(a.durationSec - track.durationSec) - Math.abs(b.durationSec - track.durationSec))[0];
}

/** Whether a tempo of `twinBpm` is the song's own tempo (within TWIN_TEMPO_TOLERANCE after folding by an octave). False when either is unknown. */
export function twinTempoMatches(songBpm: number, twinBpm: number | null | undefined): boolean {
  if (!(songBpm > 0) || !twinBpm || !(twinBpm > 0)) return false;
  return Math.abs(bestTempoRatio(songBpm, twinBpm) - 1) <= TWIN_TEMPO_TOLERANCE;
}

export interface TwinBridgePlan {
  twin: Track;
  /** How many bars the instrumental plays before it moves on to the next song. */
  holdBars: number;
  reasons: BridgeReason[];
  /** One line for the DJ readout. */
  readout: string;
}

/**
 * The bridge for A then B, or null: the pair has to be one the DJ struggles with (bridgeNeed), A has to have an instrumental twin that is A's own tempo (`twinBpmOf` gives
 * the twin's tempo, from its analysis or its stored value), and A needs TWIN_MIN_ROOM_SEC left to blend into it. The instrumental plays 4 bars, or 8 across a large gap.
 */
export function planTwinBridge(args: {
  a: BridgeSide;
  b: BridgeSide;
  library: readonly Track[];
  twinBpmOf: (twin: Track) => number | null;
  remainingSec: number;
  instrumentalnessOf?: (track: Track) => number | null;
}): TwinBridgePlan | null {
  const { a, b } = args;
  if (isInstrumentalTrack(a.track)) return null; // an instrumental going on to the next song needs no bridge of its own
  if (args.remainingSec < TWIN_MIN_ROOM_SEC) return null;
  const need = bridgeNeed(a, b);
  if (!need.needed) return null;
  const twin = findInstrumentalTwin(a.track, args.library, args.instrumentalnessOf);
  if (!twin || twin.id === b.track.id) return null;
  if (!twinTempoMatches(a.analysis.bpm, args.twinBpmOf(twin))) return null;
  const holdBars = need.large ? BRIDGE_BARS.long : BRIDGE_BARS.short;
  return {
    twin,
    holdBars,
    reasons: need.reasons,
    readout: `${a.track.title} → its instrumental (${holdBars} bars) → ${b.track.title} · ${need.reasons.map(describeBridgeReason).join(", ")}`,
  };
}
