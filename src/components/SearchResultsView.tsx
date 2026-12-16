"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useStore } from "@/lib/store";
import { searchArtists, searchPlaylists, searchTracksWithGenres } from "@/lib/search";
import { artistEntries, findArtist, parseResultsTab, pickTopResult, resultsHref, songsLedByArtist, type ArtistEntry, type ResultsTab, type TopResult } from "@/lib/searchResults";
import { PlaylistCover } from "@/components/PlaylistCover";
import { ArtistLinks } from "@/components/ArtistLinks";
import { SongActionsSheet } from "@/components/SongActionsSheet";
import { PlayIcon, StarIcon } from "@/components/Icons";
import { Button, Carousel, Chip, ChipRow, CoverArt, IconButton, MediaCard, SectionHeader, Text, TrackRow } from "@/ui";
import type { Playlist, Track } from "@/types/music";

type Tab = ResultsTab;

const TABS: { id: Tab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "songs", label: "Songs" },
  { id: "artists", label: "Artists" },
  { id: "playlists", label: "Playlists" },
];

/** How many songs the Songs list shows at first, and how many "Show more" adds. */
const RESULTS_PAGE = 100;
/** How many songs the All view shows before "Show all". */
const ALL_PREVIEW = 5;

/** The results scroll inside the page's main area, which a change of only the query string does not take back to the top. */
const scrollToTop = () => document.querySelector("main")?.scrollTo(0, 0);

const songCount = (n: number) => `${n} song${n === 1 ? "" : "s"}`;

/** A round picture for an artist: their first song's cover when it has one, else the generated gradient with the artist's initial. */
function ArtistPicture({ artist, size }: { artist: ArtistEntry; size: number }) {
  const cover = artist.tracks.find((t) => t.thumbnailUrl)?.thumbnailUrl;
  return <CoverArt src={cover} title={artist.name} size={size} className="!rounded-full" />;
}

/** The "more" button at the end of a song row: opens the sheet of things to do with the song. */
function MoreButton({ title, onOpen }: { title: string; onOpen: () => void }) {
  return (
    <IconButton label={`More options for ${title}`} onClick={onOpen} aria-haspopup="dialog">
      <span aria-hidden="true" className="text-xl leading-none">
        ⋮
      </span>
    </IconButton>
  );
}

/** A list of songs, one per row: cover, the full title, the artist, the length, and the "more" button. A tap on the row plays it and queues songs that go with it. */
function SongRows({ tracks, onMore }: { tracks: Track[]; onMore: (track: Track) => void }) {
  const playSong = useStore((s) => s.playSong);
  const currentTrackId = useStore((s) => s.currentTrack?.id);
  return (
    <div className="flex flex-col">
      {tracks.map((track) => (
        <TrackRow
          key={track.id}
          title={track.title}
          artist={track.artist}
          coverUrl={track.thumbnailUrl}
          durationSec={track.durationSec}
          active={currentTrackId === track.id}
          onPlay={() => playSong(track)}
          trailing={
            <>
              {track.playPreference === "must" && (
                <span className="text-accent-yellow" title="Must-Play" role="img" aria-label="Must-Play">
                  <StarIcon size={14} filled />
                </span>
              )}
              <MoreButton title={track.title} onOpen={() => onMore(track)} />
            </>
          }
        />
      ))}
    </div>
  );
}

/** The best match, large, with a play button: an artist, a playlist or a song. */
function TopResultCard({ result, onOpenArtist }: { result: TopResult; onOpenArtist: (artist: ArtistEntry) => void }) {
  const playTrackList = useStore((s) => s.playTrackList);
  const playSong = useStore((s) => s.playSong);
  const router = useRouter();

  let picture: React.ReactNode;
  let title: string;
  let kind: string;
  let detail: React.ReactNode;
  let play: () => void;
  let open: () => void;
  if (result.kind === "artist") {
    const { artist } = result;
    picture = <ArtistPicture artist={artist} size={88} />;
    title = artist.name;
    kind = "Artist";
    detail = songCount(artist.tracks.length);
    play = () => playTrackList(artist.tracks, 0);
    open = () => onOpenArtist(artist);
  } else if (result.kind === "playlist") {
    const { playlist } = result;
    picture = (
      <div className="h-[88px] w-[88px] shrink-0 overflow-hidden rounded-lg">
        <PlaylistCover playlist={playlist} />
      </div>
    );
    title = playlist.name;
    kind = "Playlist";
    detail = songCount(playlist.tracks.length);
    play = () => playlist.tracks.length > 0 && playTrackList(playlist.tracks, 0);
    open = () => router.push(`/playlist?id=${playlist.id}`);
  } else {
    const { track } = result;
    picture = <CoverArt src={track.thumbnailUrl} title={track.title} size={88} />;
    title = track.title;
    kind = "Song";
    detail = <ArtistLinks artist={track.artist} />;
    play = () => playSong(track);
    open = play;
  }

  return (
    <section aria-label="Top result" className="flex flex-col gap-2">
      <SectionHeader title="Top result" />
      <div className="relative flex items-center gap-4 rounded-card bg-surface-raised p-4">
        {/* Under the whole card, so a song's artist names can be links. */}
        <button type="button" onClick={open} aria-label={`${kind}: ${title}`} className="absolute inset-0 z-[1] rounded-card focus-visible:outline-2 focus-visible:outline-accent" />
        <div className="flex min-w-0 flex-1 flex-col gap-3 pr-16 text-left sm:flex-row sm:items-center sm:gap-4">
          {picture}
          <span className="min-w-0">
            <span className="block break-words text-2xl font-bold leading-tight tracking-tight text-foreground">{title}</span>
            <span className="mt-1 flex min-w-0 items-center gap-2 text-sm text-muted">
              <span className="shrink-0 rounded-full bg-background/60 px-2 py-0.5 text-xs font-semibold text-foreground">{kind}</span>
              <span className={result.kind === "song" ? "min-w-0 break-words" : "truncate"}>{detail}</span>
            </span>
          </span>
        </div>
        <IconButton label={`Play ${title}`} variant="play" onClick={play} className="absolute bottom-4 right-4 z-[2]">
          <PlayIcon size={22} className="translate-x-0.5" />
        </IconButton>
      </div>
    </section>
  );
}

/** A round artist picture with the name under it, for the sideways row. */
function ArtistCard({ artist, onOpen }: { artist: ArtistEntry; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex w-full min-w-0 flex-col items-center gap-2 rounded-lg text-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
      <ArtistPicture artist={artist} size={104} />
      <span className="min-w-0 max-w-full">
        <span className="block truncate text-sm font-semibold text-foreground">{artist.name}</span>
        <span className="block truncate text-xs text-muted">Artist</span>
      </span>
    </button>
  );
}

/** A playlist as a card with its cover, for the sideways row and the Playlists list. */
function PlaylistCard({ playlist }: { playlist: Playlist }) {
  return <MediaCard href={`/playlist?id=${playlist.id}`} cover={<PlaylistCover playlist={playlist} />} title={playlist.name} subtitle={`Playlist · ${songCount(playlist.tracks.length)}`} />;
}

/** An artist as a row, for the Artists list. */
function ArtistRow({ artist, onOpen }: { artist: ArtistEntry; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex min-h-14 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-accent">
      <ArtistPicture artist={artist} size={48} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-foreground">{artist.name}</span>
        <span className="block truncate text-xs text-muted">Artist · {songCount(artist.tracks.length)}</span>
      </span>
    </button>
  );
}

/** The artists list, paged like the songs: a short query such as "a" matches thousands of names, which should not all be drawn at once. */
function ArtistsList({ artists, onOpen }: { artists: ArtistEntry[]; onOpen: (artist: ArtistEntry) => void }) {
  const [shown, setShown] = useState(RESULTS_PAGE);
  return (
    <div className="flex flex-col">
      {artists.slice(0, shown).map((a) => (
        <ArtistRow key={a.name} artist={a} onOpen={() => onOpen(a)} />
      ))}
      {artists.length > shown && (
        <Button variant="secondary" className="mt-3 self-center" onClick={() => setShown((n) => n + RESULTS_PAGE)}>
          Show more ({artists.length - shown} left)
        </Button>
      )}
    </div>
  );
}

/** The songs list with its "Play all" button and "Show more" paging. */
function SongsList({ tracks, onMore }: { tracks: Track[]; onMore: (track: Track) => void }) {
  const playTrackList = useStore((s) => s.playTrackList);
  const [shown, setShown] = useState(RESULTS_PAGE);
  return (
    <div className="flex flex-col gap-3">
      {tracks.length > 0 && (
        <div className="flex items-center justify-between gap-3">
          <Text variant="secondary">{songCount(tracks.length)}</Text>
          <Button variant="primary" onClick={() => playTrackList(tracks, 0)}>
            Play all
          </Button>
        </div>
      )}
      <SongRows tracks={tracks.slice(0, shown)} onMore={onMore} />
      {tracks.length > shown && (
        <Button variant="secondary" className="self-center" onClick={() => setShown((n) => n + RESULTS_PAGE)}>
          Show more ({tracks.length - shown} left)
        </Button>
      )}
    </div>
  );
}

/** An artist's picture, name and songs: the search results show it in place, and /artist is a page around it. */
export function ArtistProfile({ artist, onMore }: { artist: ArtistEntry; onMore: (track: Track) => void }) {
  return (
    <>
      <div className="flex items-center gap-4">
        <ArtistPicture artist={artist} size={88} />
        <div className="min-w-0">
          <Text as="h1" variant="title" className="break-words">
            {artist.name}
          </Text>
          <Text variant="secondary">Artist · {songCount(artist.tracks.length)}</Text>
        </div>
      </div>
      <SongsList tracks={artist.tracks} onMore={onMore} />
    </>
  );
}

/**
 * The Search page's results for a submitted search, laid out like the music apps: filter chips on top (All, Songs, Artists, Playlists), then in All a top result with a play
 * button, the first songs, a row of artists and a row of playlists; each chip shows that kind in full. A song is a clean row (cover, the whole title, the artist, the length) with
 * one "more" button that opens a sheet of what you can do with it. Tapping an artist shows their songs.
 */
export function SearchResultsView({ query }: { query: string }) {
  const library = useStore((s) => s.localLibrary);
  const libraryLoaded = useStore((s) => s.libraryLoaded);
  const playlists = useStore((s) => s.playlists);

  const router = useRouter();
  const params = useSearchParams();
  // Which chip, and which artist's songs, are in the address (?tab=, ?artist=), so the Back button steps through them. The artist is kept by name: the entry itself is looked up in the
  // current library each render, so it never shows songs that have gone.
  const tab = parseResultsTab(params.get("tab"));
  const artistName = params.get("artist");
  /** Set once this page itself has moved to another view, so "Back" can step back in the history instead of replacing it. */
  const movedHere = useRef(false);
  const [moreFor, setMoreFor] = useState<Track | null>(null);

  const rankedSongs = useMemo(() => searchTracksWithGenres(library, query).map((h) => h.item), [library, query]);
  const artistIndex = useMemo(() => artistEntries(library), [library]);
  const artists = useMemo(() => searchArtists(artistIndex, query).map((h) => h.item), [artistIndex, query]);
  const matchedPlaylists = useMemo(() => searchPlaylists(playlists, query).map((h) => h.item), [playlists, query]);
  const top = useMemo(() => pickTopResult(query, { artists, playlists: matchedPlaylists, songs: rankedSongs }), [query, artists, matchedPlaylists, rankedSongs]);
  // When the search names an artist, their songs come first.
  const songs = useMemo(() => (top?.kind === "artist" ? songsLedByArtist(rankedSongs, top.artist) : rankedSongs), [top, rankedSongs]);
  const artist = useMemo(() => (artistName == null ? null : findArtist(artistIndex, artistName)), [artistIndex, artistName]);
  const show = (view: { tab?: Tab; artist?: string | null }) => {
    const target = resultsHref(query, view);
    // Already showing that view (the chip that is selected was tapped again): nothing to add to the history.
    if (target === resultsHref(query, { tab, artist: artistName })) return;
    movedHere.current = true;
    router.push(target);
    scrollToTop();
  };
  const openArtist = (entry: ArtistEntry) => show({ artist: entry.name });
  const closeArtist = () => {
    if (movedHere.current) router.back();
    else router.replace(resultsHref(query, { tab }));
    scrollToTop();
  };
  const nothing = libraryLoaded && songs.length === 0 && artists.length === 0 && matchedPlaylists.length === 0;

  const chooseTab = (next: Tab) => show({ tab: next });

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4 sm:p-6" aria-label="Search results">
      {!artist && <h1 className="sr-only">Results for &ldquo;{query}&rdquo;</h1>}
      <div className="sticky top-0 z-10 -mx-4 bg-background/95 px-4 backdrop-blur sm:-mx-6 sm:px-6">
        <ChipRow label="Filter the results">
          {TABS.map((t) => (
            <Chip key={t.id} selected={!artist && tab === t.id} onClick={() => chooseTab(t.id)}>
              {t.label}
            </Chip>
          ))}
        </ChipRow>
      </div>

      {!libraryLoaded ? (
        <Text variant="secondary">Loading your library…</Text>
      ) : nothing ? (
        <Text variant="secondary">
          No results for &ldquo;{query}&rdquo;. Try fewer or different words, a genre like &ldquo;trap&rdquo;, or a decade like &ldquo;90s&rdquo;.
        </Text>
      ) : artist ? (
        <div className="flex flex-col gap-4">
          <div>
            <Button variant="ghost" onClick={closeArtist} aria-label="Back to the results">
              ← Back
            </Button>
          </div>
          <ArtistProfile key={artist.name} artist={artist} onMore={setMoreFor} />
        </div>
      ) : tab === "songs" ? (
        songs.length === 0 ? (
          <Text variant="secondary">No songs match.</Text>
        ) : (
          <SongsList tracks={songs} onMore={setMoreFor} />
        )
      ) : tab === "artists" ? (
        artists.length === 0 ? (
          <Text variant="secondary">No artists match.</Text>
        ) : (
          <ArtistsList artists={artists} onOpen={openArtist} />
        )
      ) : tab === "playlists" ? (
        matchedPlaylists.length === 0 ? (
          <Text variant="secondary">No playlists match.</Text>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            {matchedPlaylists.map((p) => (
              <PlaylistCard key={p.id} playlist={p} />
            ))}
          </div>
        )
      ) : (
        <>
          {top && <TopResultCard result={top} onOpenArtist={openArtist} />}
          {songs.length > 0 && (
            <section aria-label="Songs" className="flex flex-col gap-1">
              <SectionHeader title="Songs" />
              <SongRows tracks={songs.slice(0, ALL_PREVIEW)} onMore={setMoreFor} />
              {songs.length > ALL_PREVIEW && (
                <Button variant="secondary" className="mt-2 self-center" onClick={() => chooseTab("songs")}>
                  Show all {songs.length} songs
                </Button>
              )}
            </section>
          )}
          {artists.length > 0 && (
            <section className="flex flex-col gap-3">
              <SectionHeader
                title="Artists"
                action={
                  artists.length > 1 ? (
                    <button type="button" onClick={() => chooseTab("artists")} className="text-sm font-semibold text-muted hover:text-foreground">
                      See all
                    </button>
                  ) : undefined
                }
              />
              <Carousel label="Artists" itemClassName="w-28">
                {artists.slice(0, 12).map((a) => (
                  <ArtistCard key={a.name} artist={a} onOpen={() => openArtist(a)} />
                ))}
              </Carousel>
            </section>
          )}
          {matchedPlaylists.length > 0 && (
            <section className="flex flex-col gap-3">
              <SectionHeader
                title="Playlists"
                action={
                  matchedPlaylists.length > 2 ? (
                    <button type="button" onClick={() => chooseTab("playlists")} className="text-sm font-semibold text-muted hover:text-foreground">
                      See all
                    </button>
                  ) : undefined
                }
              />
              <Carousel label="Playlists" itemClassName="w-40">
                {matchedPlaylists.slice(0, 12).map((p) => (
                  <PlaylistCard key={p.id} playlist={p} />
                ))}
              </Carousel>
            </section>
          )}
          {songs.length > 0 && (
            <div className="sr-only" aria-live="polite">
              {songCount(songs.length)} found
            </div>
          )}
        </>
      )}

      <SongActionsSheet track={moreFor} onClose={() => setMoreFor(null)} />
    </div>
  );
}
