"use client";

import { useStore } from "@/lib/store";
import { AiDjBoard } from "@/components/AiDjBoard";
import { ChannelStrip } from "@/components/ChannelStrip";
import { Crossfader } from "@/components/Crossfader";
import { CloseIcon, MicIcon } from "@/components/Icons";

/**
 * A live view of the AI's own mixing — the low-EQ cut, filter sweep, output
 * level, and crossfader position DualDeckStage.tsx's real transition
 * automation is actually driving, for both decks side by side. The channel
 * strips and crossfader are read-only; the user's input into a mix is Mix Now
 * or the Auto-DJ toggle. The AI DJ board on top is the exception: its feed
 * shows what the DJ does, and its EQ board is the user's to play.
 */
/** `embedded`: the mixer without its overlay (no backdrop, no close button, shown whether or not the overlay is open), for the Now Playing sheet's DJ tab. */
export function Mixer({ embedded = false }: { embedded?: boolean } = {}) {
  const open = useStore((s) => s.mixerPanelOpen);
  const toggle = useStore((s) => s.toggleMixerPanel);
  const vocalLayerVoiceLevel = useStore((s) => s.vocalLayerVoiceLevel);

  if (!open && !embedded) return null;

  return (
    <>
      {!embedded && <div className="fixed inset-x-0 top-0 bottom-[var(--dock-h)] z-40 bg-black/50" onClick={toggle} aria-hidden="true" />}
      {/* See DeckView's note: sized against the space between the top bar and the mascot's lane above the player bar. */}
      <div
        className={
          embedded
            ? "flex flex-col gap-4"
            : "fixed left-[max(1rem,env(safe-area-inset-left))] right-[max(1rem,env(safe-area-inset-right))] bottom-[calc(var(--chrome-bottom)+0.5rem)] z-50 mx-auto max-w-3xl max-h-[calc(100dvh-var(--chrome-bottom)-var(--topbar-h)-1rem)] overflow-y-auto overscroll-contain rounded-2xl bg-surface/95 backdrop-blur-xl p-4 flex flex-col gap-4 shadow-elevate-lg"
        }
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm heading">Mixer</h2>
          {!embedded && (
            <button
              type="button"
              onClick={toggle}
              className="btn-icon text-accent-purple hover:text-accent-pink"
              title="Close"
            >
              <CloseIcon />
            </button>
          )}
        </div>
        <p className="text-xs text-muted -mt-2">
          A live view of the AI&apos;s own mixing — press Mix Now or turn on Auto-DJ to watch the crossfader, filter,
          and EQ move on their own. The AI DJ board shows each move as it happens, and its EQ sliders are yours to play.
        </p>
        <AiDjBoard />
        <div className="flex flex-wrap items-start justify-center gap-4">
          <ChannelStrip deckId="A" />
          <ChannelStrip deckId="B" />
        </div>
        <Crossfader />
        {vocalLayerVoiceLevel > 0 && (
          <div className="flex items-center gap-2 text-xs text-muted">
            <span className="flex items-center gap-1"><MicIcon size={14} /> Vocals</span>
            <div className="flex-1 h-1.5 rounded-full bg-surface-hover overflow-hidden">
              <div
                className="h-full bg-accent-purple transition-[width] duration-75"
                style={{ width: `${Math.round(vocalLayerVoiceLevel * 100)}%` }}
              />
            </div>
          </div>
        )}
      </div>
    </>
  );
}
