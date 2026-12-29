"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { formatRelativeTime, isRecentlyAdded } from "@/lib/format";
import { useNow } from "@/lib/useNow";
import { useRevealed } from "@/components/RevealMore";
import { ArtistLinks } from "@/components/ArtistLinks";
import { AddToPlaylistButton } from "@/components/AddToPlaylistButton";
import { useIsAdmin } from "@/components/FeedbackOwnerProvider";
import { LikeButton } from "@/components/LikeButton";
import { SeparateStemsButton } from "@/components/SeparateStemsButton";
import { SEED_RADIO_ENABLED, SHOW_STEM_BUTTON_ON_SONGS } from "@/lib/featureFlags";
import { confirmDeleteFromLibrary } from "@/lib/confirmCopy";
import { ConfirmSheet } from "@/ui";
import { GenreBadge } from "@/components/GenreBadge";
import { TrackThumbnail } from "@/components/TrackThumbnail";
import { CloseIcon, NoEntryIcon, PauseIcon, PlayIcon, StarIcon } from "@/components/Icons";
import type { Track } from "@/types/music";

/** Image-forward grid variant of TrackList, for the Library page's browsing view. Same actions (play, Must/Do-Not-Play, add to playlist, remove, select mode) as the row list — just laid out as tiles. */
export function TrackGrid({
  tracks,
  onRemove,
  selectedIds,
  onToggleSelect,
  singleSongs = false,
}: {
  /** The tracks are search matches: a click plays that song and a radio of songs like it, not the rest of the matches. */
  singleSongs?: boolean;
  tracks: Track[];
  onRemove?: (trackId: string) => void;
  selectedIds?: Set<string>;
  onToggleSelect?: (trackId: string) => void;
}) {
  const playTrackList = useStore((s) => s.playTrackList);
  const playSong = useStore((s) => s.playSong);
  const currentTrackId = useStore((s) => s.currentTrack?.id);
  const isPlaying = useStore((s) => s.isPlaying);
  const togglePlay = useStore((s) => s.togglePlay);
  const now = useNow();
  const selectMode = Boolean(onToggleSelect);

  // Cards are memoized so a search/filter change only mounts or unmounts the
  // tiles that actually enter or leave the results — the ones that stay are
  // left alone instead of re-rendering all N. That needs every prop to be
  // referentially stable across a filter change, so the list a click plays
  // from is read through a ref (it changes on every filter) rather than
  // captured by the handler. Clicks always land after the effect has run.
  const tracksRef = useRef(tracks);
  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  const handlePlay = useCallback(
    (trackId: string) => {
      const list = tracksRef.current;
      const index = list.findIndex((t) => t.id === trackId);
      if (index < 0) return;
      if (singleSongs) playSong(list[index]);
      else playTrackList(list, index);
    },
    [playTrackList, playSong, singleSongs]
  );

  const { visible, more } = useRevealed(tracks);

  return (
    <>
    <div className="flex flex-wrap gap-4">
      {visible.map((track) => (
        <TrackCard
          key={track.id}
          track={track}
          now={now}
          selectMode={selectMode}
          isSelected={selectedIds?.has(track.id) ?? false}
          isCurrent={currentTrackId === track.id}
          isPlaying={currentTrackId === track.id && isPlaying}
          onPlay={handlePlay}
          onTogglePlay={togglePlay}
          onToggleSelect={onToggleSelect}
          onRemove={onRemove}
        />
      ))}
    </div>
    {more}
    </>
  );
}

const TrackCard = memo(function TrackCard({
  track,
  now,
  selectMode,
  isSelected,
  isCurrent,
  isPlaying,
  onPlay,
  onTogglePlay,
  onToggleSelect,
  onRemove,
}: {
  track: Track;
  now: number;
  selectMode: boolean;
  isSelected: boolean;
  isCurrent: boolean;
  /** True only for the current track while it is actually playing. */
  isPlaying: boolean;
  onPlay: (trackId: string) => void;
  onTogglePlay: () => void;
  onToggleSelect?: (trackId: string) => void;
  onRemove?: (trackId: string) => void;
}) {
  const setTrackPlayPreference = useStore((s) => s.setTrackPlayPreference);
  const startRadio = useStore((s) => s.startRadio);
  const setTrackTags = useStore((s) => s.setTrackTags);
  const [editingTags, setEditingTags] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // Tags are part of the shared song, so only the admin edits them.
  const isAdmin = useIsAdmin();
  const [tagsDraft, setTagsDraft] = useState("");
  const isNew = isRecentlyAdded(track.addedAt, now);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => (selectMode ? onToggleSelect?.(track.id) : onPlay(track.id))}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        if (selectMode) onToggleSelect?.(track.id);
        else onPlay(track.id);
      }}
      className={`group relative w-36 sm:w-40 rounded-xl p-2 cursor-pointer transition-all ${
        isSelected
          ? "bg-accent-purple/10 shadow-elevate-sm"
          : isCurrent
            ? "bg-surface-hover shadow-elevate-sm"
            : "hover:bg-surface-hover hover:shadow-elevate-sm"
      }`}
    >
      <div className="relative">
        <TrackThumbnail thumbnailUrl={track.thumbnailUrl} title={track.title} size={144} />
        {!selectMode && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (isCurrent) onTogglePlay();
              else onPlay(track.id);
            }}
            className="absolute bottom-2 right-2 w-10 h-10 rounded-full bg-gradient-to-br from-accent-teal to-accent-purple text-white flex items-center justify-center shadow-elevate-md opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 focus:opacity-100 transition-all duration-200 hover:scale-105 active:scale-95"
            title={isPlaying ? "Pause" : "Play"}
          >
            {isPlaying ? <PauseIcon size={16} /> : <PlayIcon size={16} className="translate-x-0.5" />}
          </button>
        )}
        {selectMode && (
          <input
            type="checkbox"
            checked={isSelected}
            onChange={() => onToggleSelect?.(track.id)}
            onClick={(e) => e.stopPropagation()}
            className="absolute top-1.5 left-1.5 w-4 h-4 accent-accent-purple"
          />
        )}
        {isNew && (
          <span className="absolute top-1.5 right-1.5 text-[10px] font-bold uppercase tracking-wide text-white bg-accent-teal rounded-full px-1.5 py-0.5">
            New
          </span>
        )}
      </div>

      <p className="mt-2 text-sm font-medium truncate" title={track.title}>
        {track.title}
      </p>
      <p className="text-xs text-muted break-words">
        {/* While songs are being picked, a tap anywhere on the card picks it, so the names are not links then. */}
        {selectMode ? track.artist || "Unknown artist" : <ArtistLinks artist={track.artist} />} · <span className="whitespace-nowrap">{formatRelativeTime(track.addedAt, now)}</span>
      </p>
      <div className="mt-0.5 min-h-4"><GenreBadge track={track} /></div>

      {!selectMode && (
        <div className="mt-1 flex items-center gap-0.5 opacity-100 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
          <LikeButton trackId={track.id} title={track.title} />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setTrackPlayPreference(track.id, track.playPreference === "must" ? undefined : "must");
            }}
            className={`btn-icon ${
              track.playPreference === "must" ? "text-accent-yellow" : "text-muted"
            }`}
            title={
              track.playPreference === "must"
                ? "Must-Play — click to clear"
                : "Mark Must-Play (guaranteed + first in Shuffle Play)"
            }
          >
            <StarIcon size={14} filled={track.playPreference === "must"} />
          </button>
          {isAdmin && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setTrackPlayPreference(track.id, track.playPreference === "do-not" ? undefined : "do-not");
            }}
            className={`btn-icon ${
              track.playPreference === "do-not" ? "text-accent-pink" : "text-muted"
            }`}
            title={
              track.playPreference === "do-not"
                ? "Do-Not-Play — excluded from Shuffle Play (click to clear). A direct click here still plays it."
                : "Mark Do-Not-Play (excluded from Shuffle Play)"
            }
          >
            <NoEntryIcon size={14} />
          </button>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setTagsDraft((track.tags ?? []).join(", "));
                setEditingTags(true);
              }}
              className={`btn-icon text-[11px] font-semibold ${
                track.tags && track.tags.length > 0 ? "text-accent-purple" : "text-muted"
              }`}
              title={track.tags?.length ? `Tags: ${track.tags.join(", ")}` : "Add tags (e.g. halloween, spooky)"}
            >
              #
            </button>
          )}
          {SEED_RADIO_ENABLED && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                startRadio(track);
              }}
              className="btn-icon text-muted hover:text-accent-purple text-[11px] font-semibold"
              title="Start radio: songs that go with this one"
              aria-label={`Start radio from ${track.title}`}
            >
              Radio
            </button>
          )}
          <AddToPlaylistButton track={track} />
          {SHOW_STEM_BUTTON_ON_SONGS && <SeparateStemsButton track={track} />}
          {onRemove && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                // Admin only, and for good: it takes the song out of the app for every account, so it asks first.
                setConfirmingDelete(true);
              }}
              className="btn-icon text-muted hover:text-accent-pink ml-auto"
              title="Delete from the library (admin)"
            >
              <CloseIcon size={14} />
            </button>
          )}
        </div>
      )}

      {editingTags && (
        <input
          autoFocus
          value={tagsDraft}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => setTagsDraft(e.target.value)}
          onBlur={() => {
            setTrackTags(
              track.id,
              tagsDraft
                .split(",")
                .map((t) => t.trim())
                .filter(Boolean)
            );
            setEditingTags(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          placeholder="tags, comma-separated"
          className="mt-1 w-full text-[10px] rounded bg-surface-hover border border-border/10 px-1.5 py-1 outline-none"
        />
      )}
      {/* The sheet is portaled to the page, but React still bubbles its clicks and keys up through this card (which plays the song). */}
      <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <ConfirmSheet
          copy={confirmingDelete ? confirmDeleteFromLibrary(track.title) : null}
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => {
            setConfirmingDelete(false);
            onRemove?.(track.id);
          }}
        />
      </div>
    </div>
  );
});
