"use client";

// YouTube-backed equivalent of DualDeckStage.tsx — two hidden IFrame Player
// instances instead of two <audio> elements. There's no raw audio buffer
// access through the official IFrame Player API, so this deliberately does
// NOT attempt anything DualDeckStage does with Web Audio (EQ, real
// BPM/key-matched blends, mashups, tempo ramps): transport control plus a
// basic volume crossfade is the ceiling here, not a first pass to improve
// later. Always mounted alongside DualDeckStage; each stage's effects are
// gated on `currentTrack.source` so exactly one of them owns playback at a
// time, and DualDeckStage's own background-analysis lookahead keeps running
// for upcoming local tracks even while a YouTube track is current.
import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { equalPowerGains } from "@/lib/mix-engine";
import { lookupYoutubeBpm } from "@/lib/youtubeBpm";
import { LOOKUP_LOOKAHEAD, reachableTracks } from "@/lib/lookahead";
import { estimateStructuralCues } from "@/lib/structural-estimate";
import { YT_CROSSFADE_SEC, youtubePreloadAction } from "@/lib/youtubePreload";
import type { YouTubeTrack } from "@/types/music";

type DeckId = "A" | "B";

interface YTPlayer {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setVolume: (volume: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  cueVideoById: (videoId: string) => void;
  /** startSeconds, when passed, is honored as the actual load-in point — unlike a separate seekTo() called right after loadVideoById(), which races the async load and reliably gets overridden back to 0. */
  loadVideoById: (videoId: string, startSeconds?: number) => void;
  destroy: () => void;
}

interface YTPlayerEvent {
  target: YTPlayer;
  data?: number;
}

interface YTNamespace {
  Player: new (
    element: HTMLElement,
    config: {
      playerVars?: Record<string, number>;
      events?: {
        onReady?: (e: YTPlayerEvent) => void;
        onStateChange?: (e: YTPlayerEvent) => void;
        onError?: (e: YTPlayerEvent) => void;
      };
    }
  ) => YTPlayer;
  PlayerState: { ENDED: number };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let iframeApiPromise: Promise<YTNamespace> | null = null;

function loadIframeApi(): Promise<YTNamespace> {
  if (typeof window === "undefined") return Promise.reject(new Error("Not in a browser."));
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (iframeApiPromise) return iframeApiPromise;

  iframeApiPromise = new Promise((resolve) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve(window.YT!);
    };
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.async = true;
    document.head.appendChild(script);
  });
  return iframeApiPromise;
}

/** Fixed window for the manual "Mix Now" button. Not cut further: unless the next video was already loaded ahead, it is only asked to load when the fade starts. */
const YT_MIX_NOW_SEC = 3;
const TICK_MS = 100;
/** Never seek an incoming track's drop-entry point so late that less than this much of it is left to actually play. */
const MIN_REMAINING_AFTER_DROP_ENTRY_SEC = 20;

/**
 * Where to start the incoming track in a YouTube -> YouTube crossfade —
 * lands on structural-estimate.ts's guessed drop instead of always the cold
 * open, the same "arrive at the hype" idea as DualDeckStage's real
 * dropAtSec-targeted transitions, just driven by a duration-based guess
 * since there's no real per-sample analysis to target here. Clamped so a
 * short track (or one whose estimated drop lands too close to its own end)
 * still gets a sensible amount of runway rather than seeking into its tail.
 */
function computeDropEntrySec(durationSec: number): number {
  if (durationSec <= 0) return 0;
  const { estimatedDropAtSec } = estimateStructuralCues(durationSec);
  const latestSensibleEntrySec = Math.max(0, durationSec - MIN_REMAINING_AFTER_DROP_ENTRY_SEC);
  return Math.min(estimatedDropAtSec, latestSensibleEntrySec);
}

interface ActiveFade {
  fromDeckId: DeckId;
  /** null = simple fade-to-silence (no next track, or the next track is a different source) — the queue still advances once it completes. */
  toDeckId: DeckId | null;
  startTime: number; // performance.now()
  durationMs: number;
}

export function YouTubeDeckStage() {
  const containerARef = useRef<HTMLDivElement>(null);
  const containerBRef = useRef<HTMLDivElement>(null);
  const playersRef = useRef<Record<DeckId, YTPlayer | null>>({ A: null, B: null });
  const playersReadyRef = useRef<Record<DeckId, boolean>>({ A: false, B: false });
  const pendingLoadRef = useRef<Record<DeckId, { videoId: string; play: boolean; startSeconds?: number } | null>>({
    A: null,
    B: null,
  });
  const loadedVideoId = useRef<Record<DeckId, string | null>>({ A: null, B: null });
  const activeDeckRef = useRef<DeckId>("A");
  const attemptedBpmLookupRef = useRef<Set<string>>(new Set());
  const fadeRef = useRef<ActiveFade | null>(null);
  /** The next video, loading silently on the idle player ahead of its fade (lib/youtubePreload.ts). */
  const loadedAheadRef = useRef<{ deckId: DeckId; videoId: string } | null>(null);
  const [apiReady, setApiReady] = useState(false);
  const [activeDeck, setActiveDeck] = useState<DeckId>("A");

  const currentTrack = useStore((s) => s.currentTrack);
  const queue = useStore((s) => s.queue);
  const isPlaying = useStore((s) => s.isPlaying);
  const volume = useStore((s) => s.volume);
  const seekRequest = useStore((s) => s.seekRequest);
  const clearSeekRequest = useStore((s) => s.clearSeekRequest);

  const anyYouTubeReachable =
    currentTrack?.source === "youtube" || queue.some((t) => t.source === "youtube");

  useEffect(() => {
    activeDeckRef.current = activeDeck;
  }, [activeDeck]);

  // Metadata-BPM kickoff: mirrors DualDeckStage's own analysis-kickoff
  // effect, just for a different source of the same trackAnalysis map
  // entry (see lib/youtubeBpm.ts) — one attempt per track per session,
  // never repeated even on a no-match/failure. Only the playing track and the
  // next few (lib/lookahead.ts): each lookup is a server call out to Deezer, and
  // a big library queues thousands of tracks.
  useEffect(() => {
    for (const track of reachableTracks(currentTrack, queue, LOOKUP_LOOKAHEAD)) {
      if (track.source !== "youtube") continue;
      if (useStore.getState().trackAnalysis[track.id]) continue;
      if (attemptedBpmLookupRef.current.has(track.id)) continue;
      attemptedBpmLookupRef.current.add(track.id);
      void lookupYoutubeBpm(track.id);
    }
  }, [currentTrack, queue]);

  // `new YT.Player(...)` returns its instance synchronously, but the
  // instance has no working methods until its onReady fires (the iframe's
  // postMessage handshake is async) — calling e.g. pauseVideo() on it before
  // then throws "is not a function", not just a silent no-op. Every call
  // site below goes through this instead of playersRef directly so a
  // not-yet-ready player is treated the same as no player at all.
  const getPlayer = useCallback(
    (id: DeckId): YTPlayer | null => (playersReadyRef.current[id] ? playersRef.current[id] : null),
    []
  );

  const applyLoad = useCallback((id: DeckId, videoId: string, play: boolean, startSeconds?: number) => {
    const player = playersRef.current[id];
    if (!player || !playersReadyRef.current[id]) {
      pendingLoadRef.current[id] = { videoId, play, startSeconds };
      return;
    }
    loadedVideoId.current[id] = videoId;
    if (play) player.loadVideoById(videoId, startSeconds);
    else player.cueVideoById(videoId);
  }, []);

  /** Stops and forgets a video that was loaded ahead and is not going to be faded in. */
  const dropLoadedAhead = useCallback(() => {
    const ahead = loadedAheadRef.current;
    if (!ahead) return;
    loadedAheadRef.current = null;
    getPlayer(ahead.deckId)?.pauseVideo();
    loadedVideoId.current[ahead.deckId] = null;
  }, [getPlayer]);

  // Only pull in the (fairly heavy) IFrame API script and create the two
  // hidden players once a YouTube track is actually reachable — most
  // sessions never touch this component's real work at all.
  useEffect(() => {
    if (!anyYouTubeReachable || apiReady) return;
    let cancelled = false;
    loadIframeApi().then(() => {
      if (!cancelled) setApiReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [anyYouTubeReachable, apiReady]);

  useEffect(() => {
    if (!apiReady) return;
    const YT = window.YT;
    if (!YT || !containerARef.current || !containerBRef.current) return;

    (["A", "B"] as DeckId[]).forEach((id) => {
      if (playersRef.current[id]) return; // survives Strict Mode's double-invoke
      const container = id === "A" ? containerARef.current! : containerBRef.current!;
      playersRef.current[id] = new YT.Player(container, {
        playerVars: { controls: 0, disablekb: 1, playsinline: 1, modestbranding: 1 },
        events: {
          onReady: () => {
            playersReadyRef.current[id] = true;
            const pending = pendingLoadRef.current[id];
            if (pending) {
              pendingLoadRef.current[id] = null;
              applyLoad(id, pending.videoId, pending.play, pending.startSeconds);
            }
          },
          onStateChange: (e) => {
            if (e.data === YT.PlayerState.ENDED && id === activeDeckRef.current && !fadeRef.current) {
              useStore.getState().next();
            }
          },
          // Unplayable (removed, private, or embedding disabled by the
          // owner — common for official-audio uploads) leaves the player
          // stuck at 0:00 forever with no other signal. Treat it the same
          // as the track ending: skip forward rather than silently stalling
          // the whole session on one bad video.
          onError: (e) => {
            if (id !== activeDeckRef.current || fadeRef.current) return;
            console.warn(`YouTube video ${loadedVideoId.current[id] ?? "(unknown)"} failed to play (error ${e.data}); skipping.`);
            useStore.getState().next();
          },
        },
      });
    });
  }, [apiReady, applyLoad]);

  // Track-load: react to the current track becoming a YouTube track (or
  // changing to a different YouTube track) the same way DualDeckStage's own
  // external-track-change effect does for local files.
  useEffect(() => {
    if (!currentTrack) return;
    if (currentTrack.source !== "youtube") {
      // Ownership belongs to DualDeckStage now — release both decks.
      dropLoadedAhead();
      (["A", "B"] as DeckId[]).forEach((id) => getPlayer(id)?.pauseVideo());
      return;
    }
    if (fadeRef.current) return; // a crossfade already owns loading the idle deck
    if (loadedVideoId.current[activeDeck] === currentTrack.youtubeVideoId) return;

    dropLoadedAhead();
    const idleId: DeckId = activeDeck === "A" ? "B" : "A";
    getPlayer(idleId)?.pauseVideo();
    loadedVideoId.current[idleId] = null;

    loadedVideoId.current[activeDeck] = currentTrack.youtubeVideoId;
    applyLoad(activeDeck, currentTrack.youtubeVideoId, useStore.getState().isPlaying);
    getPlayer(activeDeck)?.setVolume(Math.round(useStore.getState().volume * 100));
  }, [currentTrack, activeDeck, applyLoad, getPlayer, dropLoadedAhead]);

  useEffect(() => {
    if (!currentTrack || currentTrack.source !== "youtube") return;
    const player = getPlayer(activeDeck);
    if (!player) return;
    if (isPlaying) player.playVideo();
    else player.pauseVideo();
  }, [isPlaying, activeDeck, currentTrack, getPlayer]);

  useEffect(() => {
    if (!currentTrack || currentTrack.source !== "youtube" || fadeRef.current) return;
    getPlayer(activeDeck)?.setVolume(Math.round(volume * 100));
  }, [volume, activeDeck, currentTrack, getPlayer]);

  useEffect(() => {
    if (seekRequest == null || currentTrack?.source !== "youtube") return;
    getPlayer(activeDeck)?.seekTo(seekRequest, true);
    clearSeekRequest();
  }, [seekRequest, activeDeck, currentTrack, clearSeekRequest, getPlayer]);

  const startFade = useCallback(
    (toDeckId: DeckId | null, durationSec: number, nextTrack: YouTubeTrack | null) => {
      if (fadeRef.current) return;
      const fromDeckId = activeDeckRef.current;
      const ahead = loadedAheadRef.current;
      const alreadyLoading = ahead != null && ahead.deckId === toDeckId && ahead.videoId === nextTrack?.youtubeVideoId;
      if (alreadyLoading) loadedAheadRef.current = null; // it is the fade's now: loading it again would start it over
      else dropLoadedAhead();
      if (toDeckId && nextTrack && !alreadyLoading) {
        loadedVideoId.current[toDeckId] = nextTrack.youtubeVideoId;
        // The drop-entry point must go through loadVideoById's own
        // startSeconds argument, not a separate seekTo() call right after —
        // seekTo() called before the async load actually completes races it
        // and reliably gets silently overridden back to 0.
        applyLoad(toDeckId, nextTrack.youtubeVideoId, true, computeDropEntrySec(nextTrack.durationSec));
        getPlayer(toDeckId)?.setVolume(0);
      }
      fadeRef.current = { fromDeckId, toDeckId, startTime: performance.now(), durationMs: durationSec * 1000 };
    },
    [applyLoad, getPlayer, dropLoadedAhead]
  );

  // Core tick: position reporting + auto-transition lookahead + fade
  // progress, mirroring the shape of DualDeckStage's own 500ms/100ms loops
  // but on one interval since there's no beat-aligned automation to drive.
  useEffect(() => {
    const interval = setInterval(() => {
      const state = useStore.getState();
      if (state.currentTrack?.source !== "youtube") return;
      const activePlayer = playersRef.current[activeDeckRef.current];
      if (!activePlayer || !playersReadyRef.current[activeDeckRef.current]) return;

      const fade = fadeRef.current;
      if (fade) {
        const progress = Math.min(1, (performance.now() - fade.startTime) / fade.durationMs);
        const { outGain, inGain } = equalPowerGains(progress);
        const masterPct = state.volume * 100;
        getPlayer(fade.fromDeckId)?.setVolume(Math.round(outGain * masterPct));
        if (fade.toDeckId) getPlayer(fade.toDeckId)?.setVolume(Math.round(inGain * masterPct));
        if (progress >= 1) {
          getPlayer(fade.fromDeckId)?.pauseVideo();
          fadeRef.current = null;
          if (fade.toDeckId) {
            activeDeckRef.current = fade.toDeckId;
            setActiveDeck(fade.toDeckId);
          }
          useStore.getState().next();
        }
        return;
      }

      const duration = activePlayer.getDuration();
      const currentTime = activePlayer.getCurrentTime();
      useStore.getState().setCurrentTime(currentTime);
      if (!duration || !Number.isFinite(duration)) return;

      const nextTrack = state.queue[0];
      const remaining = duration - currentTime;
      const preload = youtubePreloadAction({
        loadedAheadId: loadedAheadRef.current?.videoId ?? null,
        nextVideoId: nextTrack?.source === "youtube" ? nextTrack.youtubeVideoId : null,
        isPlaying: state.isPlaying,
        remainingSec: remaining,
      });
      if (preload === "drop") dropLoadedAhead();
      else if (preload === "load" && nextTrack?.source === "youtube") {
        const idleId: DeckId = activeDeckRef.current === "A" ? "B" : "A";
        const idle = getPlayer(idleId); // only a ready player: a queued load would start at full volume
        if (idle) {
          idle.setVolume(0);
          applyLoad(idleId, nextTrack.youtubeVideoId, true, computeDropEntrySec(nextTrack.durationSec));
          loadedAheadRef.current = { deckId: idleId, videoId: nextTrack.youtubeVideoId };
        }
      }
      if (!nextTrack) {
        if (remaining <= YT_CROSSFADE_SEC) startFade(null, Math.max(0.5, remaining), null);
        return;
      }
      if (remaining <= YT_CROSSFADE_SEC) {
        startFade(
          nextTrack.source === "youtube" ? activeDeckRef.current === "A" ? "B" : "A" : null,
          Math.max(0.5, remaining),
          nextTrack.source === "youtube" ? nextTrack : null
        );
      }
    }, TICK_MS);

    const unsubscribe = useStore.subscribe((state, prevState) => {
      if (state.mixNowRequestId === prevState.mixNowRequestId) return;
      if (fadeRef.current) return;
      const track = state.currentTrack;
      const nextTrack = state.queue[0];
      if (!track || track.source !== "youtube" || !nextTrack) return;
      startFade(
        nextTrack.source === "youtube" ? (activeDeckRef.current === "A" ? "B" : "A") : null,
        nextTrack.source === "youtube" ? YT_MIX_NOW_SEC : Math.min(YT_MIX_NOW_SEC, 1.5),
        nextTrack.source === "youtube" ? nextTrack : null
      );
    });

    return () => {
      clearInterval(interval);
      unsubscribe();
    };
  }, [startFade, getPlayer, applyLoad, dropLoadedAhead]);

  return (
    <div className="hidden">
      <div ref={containerARef} />
      <div ref={containerBRef} />
    </div>
  );
}
