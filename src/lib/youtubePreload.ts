/**
 * When the YouTube stage (components/YouTubeDeckStage.tsx) loads the next video. Loading takes a moment, and the fade runs on the clock whether or not the
 * incoming video has begun, so it is asked to load a few seconds before the fade starts, silently, on the idle player.
 */

/** The fade window of an automatic YouTube hand-over. No beat-grid data exists for YouTube tracks, so it is always this long, not sized from BPM. */
export const YT_CROSSFADE_SEC = 3;
/** How long before the fade starts the next video is asked to load. */
export const YT_LOAD_LEAD_SEC = 4;
/** A video loaded ahead is let go only once the song has this much more left than at the load point (a seek back), so a position that jitters around that point does not reload it. */
const YT_UNLOAD_SLACK_SEC = 1;

export type YtPreloadAction = "load" | "drop" | "keep";

/**
 * What to do about the next video at this check: "load" it ahead, "drop" the one loaded ahead (it is no longer next, the song is paused, or the person sought
 * back), or "keep" things as they are. `nextVideoId` is null when what comes next is not a YouTube video.
 */
export function youtubePreloadAction(input: { loadedAheadId: string | null; nextVideoId: string | null; isPlaying: boolean; remainingSec: number }): YtPreloadAction {
  const { loadedAheadId, nextVideoId, isPlaying, remainingSec } = input;
  const loadAtSec = YT_CROSSFADE_SEC + YT_LOAD_LEAD_SEC;
  if (loadedAheadId != null) {
    return !isPlaying || nextVideoId !== loadedAheadId || remainingSec > loadAtSec + YT_UNLOAD_SLACK_SEC ? "drop" : "keep";
  }
  // Inside the fade window there is nothing to get ahead of: the fade itself loads the video.
  return isPlaying && nextVideoId != null && remainingSec <= loadAtSec && remainingSec > YT_CROSSFADE_SEC ? "load" : "keep";
}
