"use client";

import { useEffect, useRef } from "react";
import { useStore } from "@/lib/store";
import { useDjBoard } from "@/lib/djBoardStore";
import { formatTime } from "@/lib/format";
import { DualDeckStage } from "@/components/DualDeckStage";
import { YouTubeDeckStage } from "@/components/YouTubeDeckStage";
import { TrackThumbnail } from "@/components/TrackThumbnail";
import { ArtistLinks } from "@/components/ArtistLinks";
import { genreFamilies } from "@/data/styles";
import type { DjSetMode } from "@/lib/mix-engine";
import { DecksIcon, MixerIcon, NextIcon, PauseIcon, PlayIcon, PreviousIcon, QueueIcon } from "@/components/Icons";
import { GenrePairTag } from "@/components/GenrePairTag";
import { GenreTransitionPlanner } from "@/components/GenreTransitionPlanner";
import { InstrumentalLoader } from "@/components/InstrumentalLoader";

export const CROSSFADE_PRESETS = [5, 10, 15, 20, 30];

export const DJ_MODES: { id: DjSetMode; label: string; title: string }[] = [
  { id: "auto", label: "Mode: Auto", title: "No bias — pick whatever scores best" },
  { id: "club", label: "Club", title: "Favors beatmatched, EQ-driven blends over flashy effects" },
  { id: "wedding", label: "Wedding", title: "Favors clean, safe blends; avoids scratches, risers, and other flashy effects" },
  { id: "party", label: "Party", title: "Leans into crowd-hype moments — tags, word play, risers, drops" },
  { id: "chill", label: "Chill", title: "Favors long, smooth blends and reverb washes; avoids anything abrupt" },
  { id: "open-format", label: "Open Format", title: "Leans into bold genre/tempo bridges — tempo ramps, brakes, spin-ups, hard cuts" },
];

export function PlayerBar() {
  const currentTrack = useStore((s) => s.currentTrack);
  const isPlaying = useStore((s) => s.isPlaying);
  const togglePlay = useStore((s) => s.togglePlay);
  const volume = useStore((s) => s.volume);
  const setVolume = useStore((s) => s.setVolume);
  const autoDjEnabled = useStore((s) => s.autoDjEnabled);
  const djBoardOpen = useDjBoard((s) => s.open);
  const toggleDjBoard = useDjBoard((s) => s.toggle);
  const fxLayerActive = useStore((s) => s.fxLayerActive);
  const setAutoDj = useStore((s) => s.setAutoDj);
  const currentTimeSec = useStore((s) => s.currentTimeSec);
  const requestSeek = useStore((s) => s.requestSeek);
  const next = useStore((s) => s.next);
  const previous = useStore((s) => s.previous);
  const queue = useStore((s) => s.queue);
  const isTransitioning = useStore((s) => s.isTransitioning);
  const requestMixNow = useStore((s) => s.requestMixNow);
  const insertMixPending = useStore((s) => s.insertMixPending);
  const mixLoadPending = useStore((s) => s.mixLoadPending);
  const crossfadeOverrideSec = useStore((s) => s.crossfadeOverrideSec);
  const setCrossfadeOverride = useStore((s) => s.setCrossfadeOverride);
  const toggleQueuePanel = useStore((s) => s.toggleQueuePanel);
  const toggleDeckView = useStore((s) => s.toggleDeckView);
  const toggleMixerPanel = useStore((s) => s.toggleMixerPanel);
  const styleGenreHint = useStore((s) => s.styleGenreHint);
  const setStyleGenreHint = useStore((s) => s.setStyleGenreHint);
  const djMode = useStore((s) => s.djMode);
  const setDjMode = useStore((s) => s.setDjMode);
  const analyzingTrackIds = useStore((s) => s.analyzingTrackIds);
  const nextTrackAnalyzing = queue[0] ? analyzingTrackIds.has(queue[0].id) : false;
  const nowPlayingExpanded = useStore((s) => s.nowPlayingExpanded);
  const setNowPlayingExpanded = useStore((s) => s.setNowPlayingExpanded);

  // Publishes the bar's real height (it wraps to more rows on a narrow phone) so the overlays and the mascot's dock can be sized
  // to stop at its top edge: --player-bar-h in globals.css.
  const barRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty("--player-bar-h", `${el.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--player-bar-h");
    };
  }, []);

  const durationSec = currentTrack?.durationSec ?? 0;
  const progressPercent =
    durationSec > 0 ? Math.min(100, (currentTimeSec / durationSec) * 100) : 0;

  function handleSeekClick(e: React.MouseEvent<HTMLDivElement>) {
    if (!currentTrack || durationSec === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    requestSeek(Math.max(0, Math.min(1, ratio)) * durationSec);
  }

  return (
    <footer
      ref={barRef}
      className="relative min-h-20 max-tablet:min-h-16 max-tablet:flex-nowrap shrink-0 shadow-elevate-top surface-glass border-t border-border/10 pt-2 pb-2 tablet:pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] flex flex-wrap items-center gap-2 lg:gap-4"
      inert={nowPlayingExpanded ? true : undefined}
    >
      {/* On a phone the bar is a mini player: the song, play/pause and next, and a thin progress line along its top edge.
          Everything else (seek bar, previous, FX, decks, mixer, queue, Mix Now, Auto-DJ, the settings) is in the Now Playing
          sheet, which the song area below opens. */}
      <div className="tablet:hidden absolute inset-x-0 top-0 h-0.5 bg-background" aria-hidden="true">
        <div className="accent-gradient h-full" style={{ width: `${progressPercent}%` }} />
      </div>
      <div className="flex items-center gap-3 w-28 sm:w-48 lg:w-64 min-w-0 shrink-0 max-tablet:w-auto max-tablet:flex-1">
        {currentTrack ? (
          <>
            <DualDeckStage />
            <GenreTransitionPlanner />
            <InstrumentalLoader />
            <YouTubeDeckStage />
            <div
              role="button"
              tabIndex={0}
              onClick={() => setNowPlayingExpanded(true)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") setNowPlayingExpanded(true);
              }}
              className="group flex items-center gap-3 min-w-0 cursor-pointer"
              title="Open full-screen now playing"
            >
              <div className="transition-transform duration-200 group-hover:scale-105">
                <TrackThumbnail
                  thumbnailUrl={currentTrack.thumbnailUrl}
                  title={currentTrack.title}
                  size={48}
                />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{currentTrack.title}</p>
                <p className={`text-xs text-muted truncate ${isTransitioning && queue[0] ? "max-tablet:hidden" : ""}`}><ArtistLinks artist={currentTrack.artist} /></p>
                {isTransitioning && queue[0] && (
                  <p className="tablet:hidden text-xs font-semibold text-accent-pink truncate">Mixing into &ldquo;{queue[0].title}&rdquo;<GenrePairTag /></p>
                )}
              </div>
            </div>
          </>
        ) : (
          <p className="text-sm text-muted">Nothing playing</p>
        )}
      </div>

      <div className="flex-1 flex flex-col items-center gap-1 max-w-xl mx-auto min-w-0 max-tablet:flex-none max-tablet:mx-0">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={previous}
            disabled={!currentTrack}
            className="btn-icon text-accent-purple hover:text-accent-pink disabled:text-muted max-tablet:hidden!"
            title="Previous (←)"
          >
            <PreviousIcon />
          </button>
          <button
            type="button"
            onClick={togglePlay}
            disabled={!currentTrack}
            className="accent-gradient w-10 h-10 rounded-full text-background flex items-center justify-center disabled:opacity-40 shadow-elevate-md transition-transform hover:scale-105 active:scale-95"
            title={isPlaying ? "Pause (Space)" : "Play (Space)"}
          >
            {isPlaying ? <PauseIcon size={18} /> : <PlayIcon size={18} className="translate-x-0.5" />}
          </button>
          <button
            type="button"
            onClick={next}
            disabled={!currentTrack}
            className="btn-icon text-accent-purple hover:text-accent-pink disabled:text-muted"
            title="Next (→)"
          >
            <NextIcon />
          </button>
        </div>
        <div className="w-full flex items-center gap-2 font-mono text-xs tabular-nums text-muted max-tablet:hidden">
          {isTransitioning && queue[0] ? (
            <span className="flex-1 text-center text-accent-pink font-semibold truncate">
              Mixing into &ldquo;{queue[0].title}&rdquo;<GenrePairTag />
            </span>
          ) : (
            <>
              <span>{formatTime(currentTimeSec)}</span>
              <div
                className="flex-1 h-1.5 rounded-full bg-background overflow-hidden cursor-pointer"
                onClick={handleSeekClick}
              >
                <div
                  className="accent-gradient h-full rounded-full"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <span>{formatTime(durationSec)}</span>
            </>
          )}
        </div>
      </div>

      {/* Own row below 850px: between ~768 and ~815px the transport column is narrower than its own buttons and Next would sit on top of FX. */}
      <div className="max-tablet:hidden flex flex-wrap items-center gap-x-1 gap-y-1 sm:gap-x-2 justify-between min-[850px]:justify-end short-landscape:justify-end w-full min-[850px]:w-auto short-landscape:w-auto shrink-0">
        <button
          type="button"
          onClick={toggleDjBoard}
          aria-pressed={djBoardOpen}
          className={`btn-icon transition-all ${
            djBoardOpen || fxLayerActive
              ? "bg-accent-purple text-white shadow-[0_0_12px_var(--accent-purple)]"
              : "text-accent-purple/60 hover:text-accent-pink"
          }`}
          aria-label="FX"
          title="FX — open the DJ board: drag your FX sounds onto the pads and play them by hand"
        >
          <span aria-hidden="true" className="text-sm font-bold leading-none">FX</span>
        </button>
        <button
          type="button"
          onClick={toggleDeckView}
          disabled={!currentTrack}
          className="btn-icon text-accent-purple hover:text-accent-pink disabled:text-muted"
          title="Show the DJ decks — tempo, key, and what's lined up next"
        >
          <DecksIcon />
        </button>
        <button
          type="button"
          onClick={toggleMixerPanel}
          disabled={!currentTrack}
          className="btn-icon text-accent-purple hover:text-accent-pink disabled:text-muted"
          title="Mixer — watch the AI's live crossfader, EQ, and filter"
        >
          <MixerIcon />
        </button>
        <button
          type="button"
          onClick={toggleQueuePanel}
          className="btn-icon relative text-accent-purple hover:text-accent-pink"
          title="Queue (Q)"
        >
          <QueueIcon />
          {queue.length > 0 && (
            <span className="absolute -top-1 -right-1 text-[10px] leading-none bg-accent-pink text-white rounded-full w-4 h-4 flex items-center justify-center">
              {queue.length}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={requestMixNow}
          disabled={!currentTrack || queue.length === 0 || isTransitioning || nextTrackAnalyzing}
          className="btn-outline"
          title={
            nextTrackAnalyzing
              ? "Analyzing next track's beat/tempo…"
              : mixLoadPending
                ? "Loading the next song. The mix starts as soon as it can play"
              : insertMixPending
                ? "Lining up a sound mix on the next bar line. Press again to mix right away (M)"
                : "Beatmatch and mix into the next queued track now (M)"
          }
        >
          {isTransitioning ? (
            <>
              Mix<span className="max-sm:hidden">ing</span>…
            </>
          ) : nextTrackAnalyzing ? (
            <>
              <span className="sm:hidden">…</span>
              <span className="max-sm:hidden">Analyzing…</span>
            </>
          ) : mixLoadPending ? (
            <>
              <span className="sm:hidden">Load…</span>
              <span className="max-sm:hidden">Loading…</span>
            </>
          ) : insertMixPending ? (
            <>
              <span className="sm:hidden">Cue…</span>
              <span className="max-sm:hidden">Lining up…</span>
            </>
          ) : (
            <>
              Mix<span className="max-sm:hidden">&nbsp;Now</span>
            </>
          )}
        </button>
        <select
          value={djMode}
          onChange={(e) => setDjMode(e.target.value as DjSetMode)}
          title="DJ set mode — biases which transition techniques get chosen"
          className="hidden xl:block bg-surface shadow-elevate-sm rounded-full text-xs text-muted px-2 py-1.5 outline-none"
        >
          {DJ_MODES.map((m) => (
            <option key={m.id} value={m.id} title={m.title}>
              {m.label}
            </option>
          ))}
        </select>
        <select
          value={styleGenreHint ?? "auto"}
          onChange={(e) => setStyleGenreHint(e.target.value === "auto" ? null : e.target.value)}
          title="Style influence for chosen transitions"
          className="hidden xl:block bg-surface shadow-elevate-sm rounded-full text-xs text-muted px-2 py-1.5 outline-none"
        >
          <option value="auto">Style: Auto</option>
          {genreFamilies.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        <select
          value={crossfadeOverrideSec ?? "auto"}
          onChange={(e) =>
            setCrossfadeOverride(
              e.target.value === "auto" ? null : Number(e.target.value)
            )
          }
          title="Crossfade length"
          className="hidden xl:block bg-surface shadow-elevate-sm rounded-full text-xs text-muted px-2 py-1.5 outline-none"
        >
          <option value="auto">Auto</option>
          {CROSSFADE_PRESETS.map((sec) => (
            <option key={sec} value={sec}>
              {sec}s
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => setAutoDj(!autoDjEnabled)}
          data-active={autoDjEnabled}
          className="btn-outline"
          title="Toggle automatic DJ transitions"
        >
          Auto-DJ<span className="max-sm:hidden">&nbsp;{autoDjEnabled ? "On" : "Off"}</span>
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          aria-label="Volume"
          className="hidden md:block w-20 accent-accent-purple"
        />
      </div>
    </footer>
  );
}
