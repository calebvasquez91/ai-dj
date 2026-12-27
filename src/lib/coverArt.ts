/**
 * What a song's cover is, in one place, so every screen decides the same way: a song with cover art shows it (the 120 px copy in rows, grids, the queue,
 * search results and mosaics; the 600 px copy on Now Playing and the lock screen), and a song without any shows the generated gradient with its first
 * letter (CoverArt with no src). The waveform takes its colours from the picture only when there is one (waveformColors.ts).
 */
export interface CoverFields {
  thumbnailUrl?: string;
  coverUrl?: string;
}

/** What a list row, grid card, queue entry, search result or playlist mosaic passes to CoverArt: the picture, or undefined for the generated cover. */
export function listCoverSrc(track: CoverFields | null | undefined): string | undefined {
  return track?.thumbnailUrl || undefined;
}

/** The picture for the big Now Playing artwork: the 600 px copy, else the list copy, else undefined (the generated cover). */
export function bigCoverSrc(track: CoverFields | null | undefined): string | undefined {
  return track?.coverUrl || track?.thumbnailUrl || undefined;
}

/** The lock-screen artwork entries for a song, or null when it has no picture (the caller then uses the app icon). */
export function lockScreenArtwork(track: CoverFields | null | undefined): { src: string; sizes?: string; type?: string }[] | null {
  if (track?.coverUrl) return [{ src: track.coverUrl, sizes: "600x600", type: "image/jpeg" }, ...(track.thumbnailUrl ? [{ src: track.thumbnailUrl, sizes: "120x120", type: "image/jpeg" }] : [])];
  if (track?.thumbnailUrl) return [{ src: track.thumbnailUrl }];
  return null;
}
