"use client";

import { useStore } from "@/lib/store";
import { formatTime } from "@/lib/format";
import {
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
} from "@/components/Icons";

/**
 * The strip along the bottom of the landscape DJ console: the song, previous / play / next, the time bar (tap it to jump), Mix now and Auto-DJ. These are the player bar's own
 * controls on the same store actions, put here because the full-screen console covers the player bar while it is open.
 */
export function DjConsoleTransport() {
  const currentTrack = useStore((s) => s.currentTrack);
  const isPlaying = useStore((s) => s.isPlaying);
  const togglePlay = useStore((s) => s.togglePlay);
  const next = useStore((s) => s.next);
  const previous = useStore((s) => s.previous);
  const currentTimeSec = useStore((s) => s.currentTimeSec);
  const requestSeek = useStore((s) => s.requestSeek);
  const queue = useStore((s) => s.queue);
  const isTransitioning = useStore((s) => s.isTransitioning);
  const requestMixNow = useStore((s) => s.requestMixNow);
  const autoDjEnabled = useStore((s) => s.autoDjEnabled);
  const setAutoDj = useStore((s) => s.setAutoDj);
  const analyzingTrackIds = useStore((s) => s.analyzingTrackIds);

  const durationSec = currentTrack?.durationSec ?? 0;
  const progressPercent =
    durationSec > 0 ? Math.min(100, (currentTimeSec / durationSec) * 100) : 0;
  const nextTrackAnalyzing = queue[0]
    ? analyzingTrackIds.has(queue[0].id)
    : false;

  function seek(e: React.MouseEvent<HTMLDivElement>) {
    if (!currentTrack || durationSec === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    requestSeek(
      Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) *
        durationSec,
    );
  }

  return (
    <div
      className="flex shrink-0 items-center gap-2 rounded-card bg-surface-raised px-2 py-1"
      data-no-swipe=""
      data-testid="dj-console-transport"
    >
      <div className="hidden min-w-0 basis-40 sm:block">
        <p className="truncate text-xs font-medium">
          {currentTrack?.title ?? "Nothing playing"}
        </p>
        {currentTrack && (
          <p className="truncate text-[11px] text-muted">
            {currentTrack.artist}
          </p>
        )}
      </div>
      <button
        type="button"
        onClick={previous}
        disabled={!currentTrack}
        className="btn-icon text-accent-purple hover:text-accent-pink disabled:text-muted"
        title="Previous"
        aria-label="Previous song"
      >
        <PreviousIcon />
      </button>
      <button
        type="button"
        onClick={togglePlay}
        disabled={!currentTrack}
        className="accent-gradient flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-background shadow-elevate-md disabled:opacity-40"
        title={isPlaying ? "Pause" : "Play"}
        aria-label={isPlaying ? "Pause" : "Play"}
      >
        {isPlaying ? (
          <PauseIcon size={18} />
        ) : (
          <PlayIcon size={18} className="translate-x-0.5" />
        )}
      </button>
      <button
        type="button"
        onClick={next}
        disabled={!currentTrack}
        className="btn-icon text-accent-purple hover:text-accent-pink disabled:text-muted"
        title="Next"
        aria-label="Next song"
      >
        <NextIcon />
      </button>
      <div className="flex min-w-0 flex-1 items-center gap-2 font-mono text-xs tabular-nums text-muted">
        <span>{formatTime(currentTimeSec)}</span>
        {/* a tall invisible strip around the thin bar, so a finger can hit it */}
        <div
          className="flex h-8 flex-1 cursor-pointer items-center"
          onClick={seek}
          role="presentation"
        >
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-background">
            <div
              className="accent-gradient h-full rounded-full"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        </div>
        <span>{formatTime(durationSec)}</span>
      </div>
      <button
        type="button"
        onClick={requestMixNow}
        disabled={
          !currentTrack ||
          queue.length === 0 ||
          isTransitioning ||
          nextTrackAnalyzing
        }
        className="btn-outline !text-xs"
        title="Beatmatch and mix into the next queued song now"
      >
        {isTransitioning
          ? "Mixing…"
          : nextTrackAnalyzing
            ? "Analyzing…"
            : "Mix now"}
      </button>
      <button
        type="button"
        onClick={() => setAutoDj(!autoDjEnabled)}
        data-active={autoDjEnabled}
        className="btn-outline !text-xs"
        title="Toggle automatic DJ transitions"
      >
        Auto-DJ {autoDjEnabled ? "on" : "off"}
      </button>
    </div>
  );
}
