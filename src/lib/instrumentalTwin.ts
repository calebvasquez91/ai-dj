// Instrumental twins: when the DJ struggles with a pair (a big tempo gap, clashing keys, or an energy jump), the song that is playing hands over to ITS OWN instrumental first (the
// same song with no vocal, named "(Instrumental)" in the library), the instrumental plays on for a few bars, and then it moves on to the next song. The twin is a song of the same
// tempo and key, so the first step is an easy blend, and the instrumental gives the next change room to happen without a vocal fighting it. Pure: this decides whether and with which
// twin; the deck engine (components/DualDeckStage.tsx) plays it, behind INSTRUMENTAL_BRIDGE_ENABLED and the person's own switch.
import { eligibleTracks } from "@/lib/curate/eligibility";
import { BRIDGE_BARS, bridgeNeed, describeBridgeReason, foldTempo, isInstrumentalTrack, trustedBpm, type BridgeReason, type BridgeSide } from "@/lib/instrumentalBridge";
import { splitArtists } from "@/lib/searchResults";
import { bestTempoRatio } from "@/lib/tempoRatio";
import { meanEnergy } from "@/lib/track-sequencing";
import type { TrackAnalysis } from "@/lib/audio-analysis";
import type { Track } from "@/types/music";

/** A twin's tempo has to agree with the playing song's within this fraction (after the octave fold): a different edit or remix of the song is not a twin. */
export const TWIN_TEMPO_TOLERANCE = 0.03;
/** The playing song needs at least this many seconds left for the blend into its twin to happen. */
export const TWIN_MIN_ROOM_SEC = 40;

/** Words that mark a bracket as a tag about the edit or the file, not part of the song's name. */
const EDIT_WORDS = /\b(clean|dirty|explicit|edit|remix|mix|rework|bootleg|instrumental|karaoke|version|radio|extended|club|vip|acapella|acap|intro|outro|quick hit|short|transition|clap|lyrics?|video|audio|official|hd|4k|bpm|blend|flip|redrum|refunk|acappella|party starter|snip hitz|hype|feat|ft|featuring)\b/;
/** Words that mark a different backing track (a remix, a rework, a VIP version): its bracket keeps the remixer's name, so it only matches its own instrumental. */
const VERSION_WORDS = /\b(remix|bootleg|rework|redrum|refunk|flip|blend|vip)\b/;
/** Words that say which cut a "mix" is, not whose: "(Original Mix)", "(Extended Club Mix)". A "mix" with anything else in its bracket ("Jersey Club Mix") is someone's version. */
const MIX_CUT_WORDS = /\b(mix|original|album|main|club|classic|final|inch|bpm|\d+)\b/g;
/** The tags taken out of such a bracket, leaving who remade it. */
const PLAIN_TAGS = /\b(clean|dirty|explicit|edit|instrumental|karaoke|version|radio|extended|short|intro|outro|quick hit|transition|clap|acapella|acappella|acap|lyrics?|video|audio|official|hd|4k)\b/g;
/** Markers that ARE part of a song's name, wherever they are written: two parts of a song are two different tunes. */
const PART_MARKERS = /\b(?:part|pt|vol|volume|chapter|act)\b\.?\s*(?:\d+|[ivx]+\b)?|\b(?:reprise|interlude)\b/g;

/** Whether a bracket names another version of the song (VERSION_WORDS, or a named mix). */
function namesAVersion(inside: string): boolean {
  if (VERSION_WORDS.test(inside)) return true;
  return /\bmix\b/.test(inside) && /\p{L}/u.test(inside.replace(PLAIN_TAGS, " ").replace(MIX_CUT_WORDS, " "));
}

/**
 * What is left of a title once edit tags, "instrumental" and punctuation are taken off: the same song under any edit gives the same key. A bracket is dropped only when it carries a tag word
 * ("Quick Hit Dirty", "Instrumental"); other brackets are part of the name ("A Bar Song (Tipsy)"), a remix, rework, VIP version or named mix keeps who made it, and a part number or "reprise" is kept even inside a tagged bracket.
 */
export function songKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\(([^()]*)\)|\[([^[\]]*)\]/g, (_, round?: string, square?: string) => {
      const inside = round ?? square ?? "";
      if (/^\s*\d+\s*$/.test(inside)) return " "; // a copy number such as a file's "(1)"
      if (namesAVersion(inside)) return ` ${inside.replace(PLAIN_TAGS, " ")} `;
      return EDIT_WORDS.test(inside) ? ` ${(inside.match(PART_MARKERS) ?? []).join(" ")} ` : ` ${inside} `;
    })
    .replace(/\s[-–—]\s*(instrumental|karaoke)\b.*$/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\b(instrumental|karaoke|4k|hd)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The artist a song is filed under: the first artist of the credit, so "Justin Bieber ft Nicki Minaj" and "Justin Bieber ft Nicki M" are the same artist. */
export function primaryArtistKey(artist: string): string {
  const first = splitArtists(artist)[0] ?? artist;
  return first.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** The instrumental version of `track` in `library`: the same song and artist, marked as an instrumental, allowed (not Do-Not-Play, not Halloween) and passing `accept` when one is given. Null when there is none, or when `track` is itself an instrumental. */
export function findInstrumentalTwin(track: Track, library: readonly Track[], instrumentalnessOf?: (track: Track) => number | null, accept?: (candidate: Track) => boolean): Track | null {
  if (isInstrumentalTrack(track)) return null;
  const key = songKey(track.title);
  const artist = primaryArtistKey(track.artist);
  if (!key || !artist || /^unknown( artist)?$/.test(artist)) return null; // an unknown artist is no match: two untagged songs of one name may be different songs
  const found: Track[] = [];
  for (const candidate of library) {
    if (candidate.id === track.id) continue;
    if (!isInstrumentalTrack(candidate, instrumentalnessOf?.(candidate))) continue;
    if (songKey(candidate.title) !== key || primaryArtistKey(candidate.artist) !== artist) continue;
    if (accept && !accept(candidate)) continue; // judged before the closest in length is chosen, so one unfit instrumental does not hide a fit one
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
  /** The twin's tempo, folded to the playing song's octave: what its bars are counted in (a half- or double-tempo reading would double or halve the hold). */
  twinBpm: number;
  reasons: BridgeReason[];
  /** One line for the DJ readout. */
  readout: string;
}

/**
 * The bridge for A then B, or null: the pair has to be one the DJ struggles with (bridgeNeed), A has to have an instrumental twin that is A's own tempo (both tempos ones the app
 * trusts; `twinBpmOf` gives the twin's, or null), and A needs TWIN_MIN_ROOM_SEC left to blend into it. The instrumental plays 4 bars, or 8 across a large gap.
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
  const tempoA = trustedBpm(a.analysis);
  if (tempoA == null) return null; // A's tempo is a stand-in or a guess: the twin check must not rest on it
  if (isInstrumentalTrack(a.track)) return null; // an instrumental going on to the next song needs no bridge of its own
  if (args.remainingSec < TWIN_MIN_ROOM_SEC) return null;
  const need = bridgeNeed(a, b);
  if (!need.needed) return null;
  const twin = findInstrumentalTwin(a.track, args.library, args.instrumentalnessOf, (candidate) => twinTempoMatches(tempoA, args.twinBpmOf(candidate)));
  if (!twin || twin.id === b.track.id) return null;
  const holdBars = need.large ? BRIDGE_BARS.long : BRIDGE_BARS.short;
  return {
    twin,
    holdBars,
    twinBpm: foldTempo(tempoA, args.twinBpmOf(twin) ?? tempoA),
    reasons: need.reasons,
    readout: twinReadout(a.track.title, holdBars, b.track.title, need.reasons),
  };
}

/** A bridge in one line for the DJ readout. No reasons when it has taken a new destination: they were judged against the old one. */
export function twinReadout(songTitle: string, holdBars: number, nextTitle: string, reasons: readonly BridgeReason[] = []): string {
  const why = reasons.length > 0 ? ` · ${reasons.map(describeBridgeReason).join(", ")}` : "";
  return `${songTitle} → its instrumental (${holdBars} bars) → ${nextTitle}${why}`;
}

/** A song's energy for judging a pair, or null when it is not known: a failed analysis has no waveform, and its "energy" of 0 would read as a big jump next to any real song. */
export function bridgeEnergy(analysis: Pick<TrackAnalysis, "fallback" | "waveformPeaks">): number | null {
  return analysis.fallback || analysis.waveformPeaks.length === 0 ? null : meanEnergy(analysis.waveformPeaks);
}

/** A bridge in progress: A hands over to its twin, which holds `holdBars` bars and then moves on to B. */
export interface TwinBridge {
  aId: string;
  twinId: string;
  bId: string;
  holdBars: number;
  /** The tempo the hold's bars are counted in (TwinBridgePlan.twinBpm). */
  twinBpm: number;
  /** The point in the twin at which it starts its move to B; null until the twin is playing. */
  morphStartSec: number | null;
  /** The twin file decoded ahead of time, to be released when the bridge is over. */
  twinUrl: string | null;
  /** The song the twin was already queued behind before the bridge moved it to the front (it goes back there if the bridge ends before it plays), or null when the bridge brought it in. */
  twinWasAfter: string | null;
}

/** Whether the bridge owns the front of the queue while `currentId` plays: nothing else (the shuffle's AI pick) may reorder it then. */
export function bridgeHoldsQueue(bridge: TwinBridge | null, currentId: string): boolean {
  return bridge != null && (bridge.aId === currentId || bridge.twinId === currentId);
}

/**
 * What becomes of a bridge when the playing song, the next one or the switch has changed. While A plays with its twin next, it stands (unless the switch, or Auto-DJ, has been turned off). While the twin
 * plays it stands too, and a new next song becomes its destination (it still moves on after its hold). Anything else ends it, and `removeTwin` says the bridge's move of the twin has to be
 * undone: not for the song that is playing. (A bridge whose twin has had its turn never gets here: the store ends it as the queue moves off the twin.)
 */
export function reviewBridge(bridge: TwinBridge, currentId: string, nextId: string, switchedOn = true): { bridge: TwinBridge | null; removeTwin: boolean } {
  if (switchedOn && currentId === bridge.aId && nextId === bridge.twinId) return { bridge, removeTwin: false };
  if (currentId === bridge.twinId && nextId !== bridge.twinId) return { bridge: nextId === bridge.bId ? bridge : { ...bridge, bId: nextId }, removeTwin: false };
  return { bridge: null, removeTwin: currentId !== bridge.twinId };
}

/** The twin's tempo-bar length is counted from where it came in; near the end of its file the hold gives up, leaving TWIN_END_ROOM_SEC for the move to B. */
export const TWIN_END_ROOM_SEC = 25;

/** The point in the twin at which its hold of `holdBars` bars is over and its move to B starts. */
export function twinHoldEndSec(nowSec: number, holdBars: number, bpm: number, durationSec: number): number {
  const barSec = (4 * 60) / (bpm > 0 ? bpm : 120);
  return Math.min(nowSec + holdBars * barSec, Math.max(nowSec, durationSec - TWIN_END_ROOM_SEC));
}
