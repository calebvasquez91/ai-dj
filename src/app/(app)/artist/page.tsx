"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useStore } from "@/lib/store";
import { artistsOf } from "@/lib/library";
import { findArtist } from "@/lib/searchResults";
import { ArtistProfile } from "@/components/SearchResultsView";
import { SongActionsSheet } from "@/components/SongActionsSheet";
import { Button, Text } from "@/ui";
import type { Track } from "@/types/music";

/** One artist's page (/artist?name=): every song in the library that credits them, alone or with others. Reached by their name on any song. */
function ArtistPageContent() {
  const router = useRouter();
  const name = useSearchParams().get("name")?.trim() ?? "";
  const library = useStore((s) => s.localLibrary);
  const libraryLoaded = useStore((s) => s.libraryLoaded);
  const artist = useMemo(() => findArtist(artistsOf(library), name), [library, name]);
  const [moreFor, setMoreFor] = useState<Track | null>(null);

  // The pages scroll inside <main>, which keeps its place from the page before.
  useEffect(() => {
    document.querySelector("main")?.scrollTo(0, 0);
  }, [name]);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 sm:p-6">
      <div>
        <Button variant="ghost" onClick={() => (window.history.length > 1 ? router.back() : router.push("/library?view=artists"))}>
          ← Back
        </Button>
      </div>
      {!libraryLoaded ? (
        <Text variant="secondary">Loading your library…</Text>
      ) : !artist ? (
        <Text variant="secondary">{name ? `No songs by ${name} in your library.` : "No artist chosen."}</Text>
      ) : (
        <ArtistProfile key={artist.name} artist={artist} onMore={setMoreFor} />
      )}
      <SongActionsSheet track={moreFor} onClose={() => setMoreFor(null)} />
    </div>
  );
}

export default function ArtistPage() {
  return (
    <Suspense>
      <ArtistPageContent />
    </Suspense>
  );
}
