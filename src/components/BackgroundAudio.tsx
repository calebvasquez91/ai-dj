"use client";

import { useEffect, useMemo, useRef } from "react";
import { useStore } from "@/lib/store";
import { SETTLE_INTERRUPTION_EVENT, WAKE_AUDIO_EVENT, mediaPositionState, silentWavDataUri } from "@/lib/backgroundAudio";

/** The Media Session API and the iOS audio session are not in every TypeScript DOM lib; typed here for what is used. */
type AudioSessionNavigator = Navigator & { audioSession?: { type: string } };

/**
 * Keeps the music alive when the screen locks or the app is backgrounded, and gives the OS something to show:
 *
 * 1. The iOS audio session is set to "playback" (Safari 16.4+), the category music apps use, so Web Audio keeps running
 *    with the screen locked and the silent switch on.
 * 2. A hidden, silent, looping <audio> element plays whenever a song is loaded, playing or paused. The mix runs through Web Audio, and during a
 *    Song Sync morph the playing track is handed from its <audio> element to the stretcher, so for several bars no media
 *    element was playing at all — which is when a locked phone stopped counting the page as playing audio and muted it
 *    while the app's own clock carried on. The keep-alive element is always there to be that media. It also keeps going while
 *    the music is paused: a phone only sends the lock screen's and a Bluetooth device's Play button to a page that still has
 *    live media, so a paused page used to lose those buttons. Once something else has stopped it, though, it is started again
 *    only while the music plays: starting it takes the phone's audio from whatever other app is playing.
 * 3. The Media Session API tells the OS what is playing: title, artist, artwork, position, and play / pause / next /
 *    previous / seek buttons for the lock screen, notification shade, headphones and car.
 *
 * Renders only the hidden element; the rest is effects.
 */
export function BackgroundAudio() {
  const currentTrack = useStore((s) => s.currentTrack);
  const isPlaying = useStore((s) => s.isPlaying);
  const currentTimeSec = useStore((s) => s.currentTimeSec);
  const keepAliveRef = useRef<HTMLAudioElement>(null);
  const silence = useMemo(() => silentWavDataUri(), []);
  // The keep-alive element runs whenever there is a song to control, not only while it plays (see (2) above).
  const wantSession = currentTrack != null;

  // (1) The audio session category.
  useEffect(() => {
    const session = (navigator as AudioSessionNavigator).audioSession;
    if (!session) return;
    try {
      session.type = "playback";
    } catch {
      // an older WebKit with a partial implementation — the keep-alive element below still covers it
    }
  }, []);

  // (2) The keep-alive element starts with the music and is left running through a pause. If the browser or a phone call stopped it,
  // the next touch or the return to the page starts it again, but only while music is meant to be playing: a paused app must not
  // take the audio from another one just by being looked at.
  useEffect(() => {
    const el = keepAliveRef.current;
    if (!el) return;
    function start() {
      if (el && el.paused) el.play().catch(() => {});
    }
    if (!wantSession) {
      el.pause();
      return;
    }
    if (!isPlaying) return;
    start();
    const retry = () => {
      if (document.visibilityState === "visible") start();
    };
    window.addEventListener("pointerdown", retry, true);
    window.addEventListener("keydown", retry, true);
    window.addEventListener("pageshow", retry);
    window.addEventListener("focus", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.removeEventListener("pointerdown", retry, true);
      window.removeEventListener("keydown", retry, true);
      window.removeEventListener("pageshow", retry);
      window.removeEventListener("focus", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [wantSession, isPlaying]);

  // (3a) What is playing.
  useEffect(() => {
    if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
    if (!currentTrack) {
      navigator.mediaSession.metadata = null;
      return;
    }
    const appIcon = [{ src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" }];
    const describe = (artwork: MediaImage[]) =>
      new MediaMetadata({ title: currentTrack.title, artist: currentTrack.artist, album: "Que DJ", artwork });
    // A cosmetic feature must never take the player down: an artwork URL the browser rejects makes the constructor
    // throw (and a throw inside an effect unmounts the layout), so fall back to the app icon, then to no artwork.
    try {
      navigator.mediaSession.metadata = describe(currentTrack.thumbnailUrl ? [{ src: currentTrack.thumbnailUrl }] : appIcon);
    } catch {
      try {
        navigator.mediaSession.metadata = describe(appIcon);
      } catch {
        navigator.mediaSession.metadata = null;
      }
    }
  }, [currentTrack]);

  // (3b) Whether it is playing, and how far in.
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    navigator.mediaSession.playbackState = !currentTrack ? "none" : isPlaying ? "playing" : "paused";
  }, [currentTrack, isPlaying]);

  const positionSecond = Math.floor(currentTimeSec);
  useEffect(() => {
    if (!("mediaSession" in navigator) || !currentTrack) return;
    const state = mediaPositionState(currentTrack.durationSec, positionSecond);
    try {
      // No usable duration (a YouTube track): clear it, so the previous track's progress isn't left on the lock screen.
      if (state) navigator.mediaSession.setPositionState(state);
      else navigator.mediaSession.setPositionState();
    } catch {
      // a browser that rejects it keeps showing no progress bar; nothing else depends on it
    }
  }, [currentTrack, positionSecond]);

  // (3c) The buttons. Handlers read the store when pressed, so they never go stale and are registered once.
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const session = navigator.mediaSession;
    const pause = () => {
      useStore.setState({ isPlaying: false });
      // The app may already be paused for a call, so this press changes nothing in the store: say that the user wants it to stay paused.
      window.dispatchEvent(new Event(SETTLE_INTERRUPTION_EVENT));
    };
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", () => {
        useStore.setState((s) => (s.currentTrack ? { isPlaying: true } : s));
        // Inside the button press itself: the browser lets sound start here, and may not a moment later (after a render). The
        // keep-alive element comes back first, then the player wakes its audio context and restarts a deck the system paused.
        keepAliveRef.current?.play().catch(() => {});
        window.dispatchEvent(new Event(WAKE_AUDIO_EVENT));
      }],
      ["pause", pause],
      ["stop", pause],
      ["nexttrack", () => useStore.getState().next()],
      ["previoustrack", () => useStore.getState().previous()],
      ["seekto", (details) => {
        if (details.seekTime != null) useStore.getState().requestSeek(details.seekTime);
      }],
    ];
    for (const [action, handler] of handlers) {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // an action this browser doesn't support is simply not offered
      }
    }
    return () => {
      for (const [action] of handlers) {
        try {
          session.setActionHandler(action, null);
        } catch {
          // nothing to undo
        }
      }
    };
  }, []);

  return <audio ref={keepAliveRef} src={silence} loop playsInline preload="auto" aria-hidden="true" tabIndex={-1} className="hidden" data-keepalive="true" />;
}
