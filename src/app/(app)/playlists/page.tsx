"use client";

import { useRouter } from "next/navigation";
import { useStore } from "@/lib/store";
import { newestFirst } from "@/lib/homeSections";
import { PlusIcon, SparklesIcon } from "@/components/Icons";
import { useCurateUi } from "@/lib/curateClient";
import { SmartPlaylists } from "@/components/SmartPlaylists";
import { PlaylistCover } from "@/components/PlaylistCover";
import { Button, MediaCard, Skeleton, Text } from "@/ui";

export default function PlaylistsPage() {
  const router = useRouter();
  const playlists = useStore((s) => s.playlists);
  const playlistsLoaded = useStore((s) => s.playlistsLoaded);
  const createPlaylist = useStore((s) => s.createPlaylist);

  async function handleCreate() {
    const id = await createPlaylist();
    if (id) router.push(`/playlist?id=${id}`);
  }

  const ordered = newestFirst(playlists);
  const count = (n: number) => `${n} song${n === 1 ? "" : "s"}`;

  return (
    <div className="flex flex-col gap-6 p-4 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Playlists</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => useCurateUi.getState().show()}>
            <SparklesIcon size={14} />
            Create with DJ
          </Button>
          <Button variant="primary" onClick={handleCreate}>
            <PlusIcon size={14} />
            New playlist
          </Button>
        </div>
      </div>

      {!playlistsLoaded ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 desktop:grid-cols-5" aria-busy="true" aria-label="Loading playlists">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="aspect-square" />
          ))}
        </div>
      ) : playlists.length === 0 ? (
        <Text variant="secondary">Playlists you create will show up here.</Text>
      ) : (
        <>
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 desktop:grid-cols-5">
            {ordered.map((p) => (
              <li key={p.id} className={p.theme === "spooky" ? "spooky-card-pulse rounded-card" : undefined}>
                <MediaCard
                  href={`/playlist?id=${p.id}`}
                  cover={
                    p.theme === "spooky" ? (
                      <div
                        className="flex h-full w-full items-center justify-center rounded-lg text-5xl"
                        style={{ background: "linear-gradient(135deg, #1a0500, #3d1200)" }}
                        aria-hidden="true"
                      >
                        🎃
                      </div>
                    ) : (
                      <PlaylistCover playlist={p} />
                    )
                  }
                  title={p.name}
                  subtitle={count(p.tracks.length)}
                />
              </li>
            ))}
          </ul>
        </>
      )}
      <SmartPlaylists />
    </div>
  );
}
