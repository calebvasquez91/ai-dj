"use client";

import { ArtistLinks } from "@/components/ArtistLinks";
import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { useGenreClient } from "@/lib/genreClient";
import { SEED_RADIO_ENABLED } from "@/lib/featureFlags";
import { useIsAdmin } from "@/components/FeedbackOwnerProvider";
import { confirmRemoveSongCover, confirmRemoveSongFromPlaylist } from "@/lib/confirmCopy";
import { ConfirmSheet, CoverArt, Sheet, Text } from "@/ui";
import type { Track } from "@/types/music";

/** One line of the sheet: a full-width, 48px-tall button. */
function Action({ label, onClick, detail, disabled = false }: { label: string; onClick: () => void; detail?: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={disabled ? undefined : onClick}
      // aria-disabled, not disabled: a disabled button leaves the tab order, so a keyboard or screen-reader user would never reach the row to hear why it is greyed.
      aria-disabled={disabled || undefined}
      className="flex min-h-12 w-full items-center justify-between gap-3 rounded-lg px-3 text-left text-base text-foreground hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent aria-disabled:cursor-default aria-disabled:opacity-60 aria-disabled:hover:bg-transparent"
    >
      <span className="min-w-0">{label}</span>
      {detail && <span className="shrink-0 text-xs text-muted">{detail}</span>}
    </button>
  );
}

/** How long the confirmation ("Added to queue") shows before the sheet closes (ms). */
const DONE_MS = 900;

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
  const removeTrackFromPlaylist = useStore((s) => s.removeTrackFromPlaylist);
  const reclassify = useGenreClient((s) => s.reclassify);
  const setTrackCover = useStore((s) => s.setTrackCover);
  // The library's copy of the song says whether this account added it (playlist copies do not): the admin and the account that added a song may change its cover.
  const addedByMe = useStore((s) => (track ? s.localLibrary.find((t) => t.id === track.id)?.addedByMe === true : false));
  const isAdmin = useIsAdmin();
  const canEditCover = isAdmin || addedByMe;
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [coverBusy, setCoverBusy] = useState(false);
  const [removingCover, setRemovingCover] = useState(false);
  // What was just done ("Added to queue"), shown for a moment before the sheet closes so the tap is seen to have worked.
  const [done, setDone] = useState<string | null>(null);
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (doneTimer.current) clearTimeout(doneTimer.current);
    },
    []
  );
  // The playlist this song is about to be taken out of (asks first; the song stays in the library).
  const [removingFrom, setRemovingFrom] = useState<{ id: string; name: string } | null>(null);
  // Whether the list of playlists is showing instead of the actions (kept per song: a different song starts on the actions again).
  const [pickingFor, setPickingFor] = useState<string | null>(null);
  const picking = track != null && pickingFor === track.id;

  // `close` and the sheet's own onClose are kept the same function across renders: the design-system Sheet re-runs its open effect (and takes focus back to its panel) whenever its onClose changes.
  const onCloseRef = useRef(onClose);
  const removingRef = useRef(removingFrom);
  const removingCoverRef = useRef(removingCover);
  useEffect(() => {
    onCloseRef.current = onClose;
    removingRef.current = removingFrom;
    removingCoverRef.current = removingCover;
  });
  const close = useCallback(() => {
    if (doneTimer.current) clearTimeout(doneTimer.current);
    setDone(null);
    setPickingFor(null);
    onCloseRef.current();
  }, []);
  // While the "remove from playlist?" confirmation is up, an Escape is the confirmation's own: it must not also close this sheet (both listen on the document).
  const closeSheet = useCallback(() => {
    if (removingRef.current || removingCoverRef.current) return;
    close();
  }, [close]);

  /** Sends the chosen picture; the server checks and resizes it and answers with the new cover's addresses. */
  const uploadCover = async (trackId: string, file: File) => {
    setCoverBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch(`/api/tracks/${trackId}/cover`, { method: "PUT", body });
      const data = (await res.json().catch(() => null)) as { error?: string; coverUrl?: string; thumbnailUrl?: string; coverSource?: "manual" } | null;
      if (!res.ok || !data?.coverUrl || !data.thumbnailUrl) {
        finish(data?.error ?? "Couldn't change the cover");
        return;
      }
      setTrackCover(trackId, { thumbnailUrl: data.thumbnailUrl, coverUrl: data.coverUrl, coverSource: "manual" });
      finish("Cover changed");
    } catch {
      finish("Couldn't change the cover");
    } finally {
      setCoverBusy(false);
    }
  };

  const removeCover = async (trackId: string) => {
    setCoverBusy(true);
    try {
      const res = await fetch(`/api/tracks/${trackId}/cover`, { method: "DELETE" });
      if (!res.ok) {
        finish("Couldn't remove the cover");
        return;
      }
      setTrackCover(trackId, null);
      finish("Cover removed");
    } catch {
      finish("Couldn't remove the cover");
    } finally {
      setCoverBusy(false);
    }
  };

  /** Shows what was done, then closes the sheet. */
  const finish = (message: string) => {
    setDone(message);
    if (doneTimer.current) clearTimeout(doneTimer.current);
    doneTimer.current = setTimeout(close, DONE_MS);
  };

  return (
    <Sheet open={track != null} onClose={closeSheet} title={track ? (picking ? "Add to playlist" : track.title) : "Song"} bottomOffset="0px">
      {track && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <CoverArt src={track.thumbnailUrl} title={track.title} size={48} />
            <div className="min-w-0">
              <Text variant="secondary" className="break-words">
                {picking ? track.title : <ArtistLinks artist={track.artist} onNavigate={closeSheet} />}
              </Text>
              {picking && (
                <Text variant="caption" className="break-words">
                  <ArtistLinks artist={track.artist} onNavigate={closeSheet} />
                </Text>
              )}
            </div>
          </div>

          {done ? (
            <p role="status" className="flex min-h-12 items-center gap-2 px-3 text-base font-semibold text-accent-teal">
              <span aria-hidden="true">✓</span> {done}
            </p>
          ) : picking ? (
            <div className="flex flex-col">
              {playlists.length === 0 && <p className="px-3 py-2 text-sm text-muted">No playlists yet.</p>}
              {playlists.map((playlist) => {
                const inPlaylist = playlist.tracks.some((t) => t.id === track.id);
                // A playlist such as Spooky Music holds some songs only because their tags match its rule: there is no row to delete, so it cannot be taken out of them.
                const byTags = inPlaylist && (playlist.autoIncludedTrackIds?.includes(track.id) ?? false);
                return (
                  <Action
                    key={playlist.id}
                    label={playlist.name}
                    disabled={byTags}
                    detail={byTags ? "✓ In it by its tags" : inPlaylist ? "✓ In it · tap to remove" : undefined}
                    onClick={() => {
                      if (inPlaylist) {
                        setRemovingFrom({ id: playlist.id, name: playlist.name });
                        return;
                      }
                      addTrackToPlaylist(playlist.id, track);
                      finish(`Added to ${playlist.name}`);
                    }}
                  />
                );
              })}
              <Action
                label="+ New playlist"
                onClick={async () => {
                  const id = await createPlaylist();
                  if (id) {
                    addTrackToPlaylist(id, track);
                    finish("Added to your new playlist");
                  } else close();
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
                  finish("Added to queue");
                }}
              />
              {SEED_RADIO_ENABLED && (
                <Action
                  label="Start radio"
                  detail="songs that go with this one"
                  onClick={() => {
                    startRadio(track);
                    finish("Starting radio");
                  }}
                />
              )}
              <Action label="Add to playlist" onClick={() => setPickingFor(track.id)} />
              <Action
                label={track.playPreference === "must" ? "Clear Must-Play" : "Mark Must-Play"}
                detail={track.playPreference === "must" ? "★ guaranteed in Shuffle Play" : "guaranteed in Shuffle Play"}
                onClick={() => {
                  const clearing = track.playPreference === "must";
                  setTrackPlayPreference(track.id, clearing ? undefined : "must");
                  finish(clearing ? "Must-Play cleared" : "Marked Must-Play");
                }}
              />
              {isAdmin && (
                <Action
                  label={track.playPreference === "do-not" ? "Clear Do-Not-Play" : "Mark Do-Not-Play"}
                  detail="excluded from Shuffle Play"
                  onClick={() => {
                    const clearing = track.playPreference === "do-not";
                    setTrackPlayPreference(track.id, clearing ? undefined : "do-not");
                    finish(clearing ? "Do-Not-Play cleared" : "Marked Do-Not-Play");
                  }}
                />
              )}
              {canEditCover && (
                <>
                  <Action label="Change cover" detail={coverBusy ? "working…" : "JPEG, PNG or GIF"} disabled={coverBusy} onClick={() => fileInput.current?.click()} />
                  {track.coverUrl && <Action label="Remove cover" detail="back to the generated cover" disabled={coverBusy} onClick={() => setRemovingCover(true)} />}
                </>
              )}
              <Action
                label="Re-classify genre"
                onClick={() => {
                  void reclassify({ trackIds: [track.id] });
                  finish("Re-reading the genre");
                }}
              />
            </div>
          )}
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/gif"
            className="hidden"
            data-testid="cover-file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void uploadCover(track.id, file);
            }}
          />
          <ConfirmSheet
            copy={removingCover ? confirmRemoveSongCover(track.title) : null}
            onCancel={() => setRemovingCover(false)}
            onConfirm={() => {
              setRemovingCover(false);
              void removeCover(track.id);
            }}
          />
          <ConfirmSheet
            copy={removingFrom ? confirmRemoveSongFromPlaylist(track.title, removingFrom.name) : null}
            onCancel={() => setRemovingFrom(null)}
            onConfirm={() => {
              const target = removingFrom;
              setRemovingFrom(null);
              if (!target) return;
              removeTrackFromPlaylist(target.id, track.id);
              finish(`Removed from ${target.name}`);
            }}
          />
        </div>
      )}
    </Sheet>
  );
}
