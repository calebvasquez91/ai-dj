"use client";

import { useState } from "react";
import { useStore } from "@/lib/store";
import { useGenreClient } from "@/lib/genreClient";
import { SEED_RADIO_ENABLED } from "@/lib/featureFlags";
import { CoverArt, Sheet, Text } from "@/ui";
import type { Track } from "@/types/music";

/** One line of the sheet: a full-width, 48px-tall button. */
function Action({ label, onClick, detail }: { label: string; onClick: () => void; detail?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-12 w-full items-center justify-between gap-3 rounded-lg px-3 text-left text-base text-foreground hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent"
    >
      <span className="min-w-0">{label}</span>
      {detail && <span className="shrink-0 text-xs text-muted">{detail}</span>}
    </button>
  );
}

/**
 * What a song's "more" button opens, as in the music apps: a sheet from the bottom with the song at the top and the things to do with it, one to a line (add to the queue,
 * start a radio from it, add it to a playlist, mark it Must-Play, re-read its genre). It replaces the row of small icon buttons that squeezed the song's name on a phone.
 */
export function SongActionsSheet({ track, onClose }: { track: Track | null; onClose: () => void }) {
  const enqueue = useStore((s) => s.enqueue);
  const startRadio = useStore((s) => s.startRadio);
  const setTrackPlayPreference = useStore((s) => s.setTrackPlayPreference);
  const playlists = useStore((s) => s.playlists);
  const createPlaylist = useStore((s) => s.createPlaylist);
  const addTrackToPlaylist = useStore((s) => s.addTrackToPlaylist);
  const reclassify = useGenreClient((s) => s.reclassify);
  // Whether the list of playlists is showing instead of the actions (kept per song: a different song starts on the actions again).
  const [pickingFor, setPickingFor] = useState<string | null>(null);
  const picking = track != null && pickingFor === track.id;

  const close = () => {
    setPickingFor(null);
    onClose();
  };

  return (
    <Sheet open={track != null} onClose={close} title={track ? (picking ? "Add to playlist" : track.title) : "Song"} bottomOffset="0px">
      {track && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <CoverArt src={track.thumbnailUrl} title={track.title} size={48} />
            <div className="min-w-0">
              <Text variant="secondary" className="truncate">
                {picking ? track.title : track.artist || "Unknown artist"}
              </Text>
              {picking && <Text variant="caption" className="truncate">{track.artist || "Unknown artist"}</Text>}
            </div>
          </div>

          {picking ? (
            <div className="flex flex-col">
              {playlists.length === 0 && <p className="px-3 py-2 text-sm text-muted">No playlists yet.</p>}
              {playlists.map((playlist) => {
                const inPlaylist = playlist.tracks.some((t) => t.id === track.id);
                return (
                  <Action
                    key={playlist.id}
                    label={playlist.name}
                    detail={inPlaylist ? "✓ Added" : undefined}
                    onClick={() => {
                      if (!inPlaylist) addTrackToPlaylist(playlist.id, track);
                      close();
                    }}
                  />
                );
              })}
              <Action
                label="+ New playlist"
                onClick={async () => {
                  const id = await createPlaylist();
                  if (id) addTrackToPlaylist(id, track);
                  close();
                }}
              />
              <Action label="Back" onClick={() => setPickingFor(null)} />
            </div>
          ) : (
            <div className="flex flex-col">
              <Action
                label="Add to queue"
                onClick={() => {
                  enqueue(track);
                  close();
                }}
              />
              {SEED_RADIO_ENABLED && (
                <Action
                  label="Start radio"
                  detail="songs that go with this one"
                  onClick={() => {
                    startRadio(track);
                    close();
                  }}
                />
              )}
              <Action label="Add to playlist" onClick={() => setPickingFor(track.id)} />
              <Action
                label={track.playPreference === "must" ? "Clear Must-Play" : "Mark Must-Play"}
                detail={track.playPreference === "must" ? "★ guaranteed in Shuffle Play" : "guaranteed in Shuffle Play"}
                onClick={() => {
                  setTrackPlayPreference(track.id, track.playPreference === "must" ? undefined : "must");
                  close();
                }}
              />
              <Action
                label="Re-classify genre"
                onClick={() => {
                  void reclassify({ trackIds: [track.id] });
                  close();
                }}
              />
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
