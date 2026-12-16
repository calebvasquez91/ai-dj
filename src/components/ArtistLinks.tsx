"use client";

import { useRouter } from "next/navigation";
import { Fragment, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { artistHref, artistKey, parseArtistCredit } from "@/lib/artistCredit";
import { useStore } from "@/lib/store";
import { DESKTOP_MEDIA_QUERY } from "@/lib/viewport";

/** How long a chosen name shrinks and grows before the page changes; .artist-link[data-popping] in globals.css is the animation. */
const POP_MS = 220;

/** Closes what would sit on top of the artist page: Now Playing, the deck view, and the queue where it is an overlay. */
function uncoverPage() {
  const state = useStore.getState();
  state.setNowPlayingExpanded(false);
  if (state.deckViewOpen) state.toggleDeckView();
  if (state.queuePanelOpen && !window.matchMedia(DESKTOP_MEDIA_QUERY).matches) state.toggleQueuePanel();
}

function isShowing(name: string): boolean {
  if (window.location.pathname !== "/artist") return false;
  return artistKey(new URLSearchParams(window.location.search).get("name") ?? "") === artistKey(name);
}

// Song rows play on a click, Enter or Space, so none of those may travel up from a name.
const keepFromRow = (e: MouseEvent) => e.stopPropagation();
const keepKeysFromRow = (e: KeyboardEvent) => {
  if (e.key === "Enter" || e.key === " ") e.stopPropagation();
};

// A plain anchor, with the "popping" mark set on the element itself: the library grid draws every song at once, some 14,000 names, so each must cost next to nothing.
function ArtistLink({ name, onNavigate, children }: { name: string; onNavigate?: () => void; children: ReactNode }) {
  const router = useRouter();

  function handleClick(e: MouseEvent<HTMLAnchorElement>) {
    e.stopPropagation();
    // A click meant for a new tab or window is the browser's to handle.
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const link = e.currentTarget;
    if (link.dataset.popping) return;
    link.dataset.popping = "true";
    setTimeout(() => {
      delete link.dataset.popping;
      uncoverPage();
      onNavigate?.();
      if (!isShowing(name)) router.push(artistHref(name));
    }, POP_MS);
  }

  return (
    <a
      href={artistHref(name)}
      className="artist-link"
      title={`Songs by ${name}`}
      onClick={handleClick}
      onMouseDown={keepFromRow}
      onKeyDown={keepKeysFromRow}
    >
      {children}
    </a>
  );
}

/**
 * An artist credit with each artist's name a link to their page; the commas, "&", "vs", "ft" and so on between the names are plain text. Choosing a name never
 * reaches the row around it. `renderText` draws each stretch (the search box highlights what matched); `onNavigate` closes whatever the credit is shown in.
 */
export function ArtistLinks({
  artist,
  fallback = "Unknown artist",
  renderText = (text) => text,
  onNavigate,
}: {
  artist: string;
  fallback?: string;
  renderText?: (text: string) => ReactNode;
  onNavigate?: () => void;
}) {
  if (!artist.trim()) return <>{fallback}</>;
  return (
    <>
      {parseArtistCredit(artist).map((part, i) =>
        part.artist ? (
          <ArtistLink key={`${i}-${part.text}`} name={part.artist} onNavigate={onNavigate}>
            {renderText(part.text)}
          </ArtistLink>
        ) : (
          <Fragment key={i}>{renderText(part.text)}</Fragment>
        )
      )}
    </>
  );
}
