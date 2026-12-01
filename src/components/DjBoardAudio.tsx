"use client";

import { useEffect } from "react";
import { useStore } from "@/lib/store";
import { useDjBoard } from "@/lib/djBoardStore";
import { createPadPlayer, type PadAudioContext } from "@/lib/padPlayer";
import { getPadOutput, setFallbackVolume } from "@/lib/padOutput";
import { isHalloweenFx } from "@/lib/fxAffinity";
import { SPOOKY_FX_BASE_GAIN } from "@/lib/spookyFx";
import { scaledFxGain } from "@/lib/layerMix";

/**
 * The sound of the DJ board. Renders nothing; always mounted (the deck engine is only there while a song is loaded, and the pads must work without one). It makes the pad player
 * (lib/padPlayer.ts), decodes the sounds on pads ahead of their first press, and plays a pad's sound each time the board's store says it was pressed, through the deck engine's master
 * graph when there is one and its own output otherwise (lib/padOutput.ts). It touches nothing the Auto DJ does: its FX, scratches and transitions run exactly as before, and the pads
 * sound on top of them.
 */
export function DjBoardAudio() {
  useEffect(() => {
    const player = createPadPlayer({
      getContext: () => (getPadOutput()?.ctx as unknown as PadAudioContext | undefined) ?? null,
      getDestination: () => getPadOutput()?.master ?? null,
      getLevel: () => scaledFxGain(SPOOKY_FX_BASE_GAIN, useStore.getState().fxLevel),
      decode: async (url) => {
        const output = getPadOutput();
        if (!output) throw new Error("no audio");
        const res = await fetch(url);
        if (!res.ok) throw new Error(`FX fetch failed (${res.status})`);
        return output.ctx.decodeAudioData(await res.arrayBuffer());
      },
    });

    /** The FX sound for a pad or list row, only while the playlist may use it (a Halloween sound only in Spooky Music, never elsewhere: lib/fxAffinity.ts). */
    const usableFx = (fxId: string | null | undefined) => {
      const fx = fxId ? useStore.getState().fxLibrary.find((f) => f.id === fxId) : undefined;
      return fx && isHalloweenFx(fx) === (useStore.getState().activePlaylistTheme === "spooky") ? fx : null;
    };

    // Decoding needs an audio context, and a context made without a tap may not start: so the sounds are decoded ahead only once the board has been opened (a tap on FX), never on page load.
    const syncPadSounds = () => {
      const board = useDjBoard.getState();
      player.retain(board.pads);
      if (!board.open) return;
      for (const id of board.pads) {
        const fx = usableFx(id);
        if (fx) void player.load(fx.id, fx.sourceUrl);
      }
    };

    setFallbackVolume(useStore.getState().volume);
    const unsubscribeBoard = useDjBoard.subscribe((state, prev) => {
      if (prev.open && !state.open) player.stop(); // closing the board stops what it started: a long sound must not play on with nothing on screen to stop it
      if (state.pads !== prev.pads || state.open !== prev.open) syncPadSounds();
      if (state.trigger.seq !== prev.trigger.seq) {
        const fx = usableFx(state.pads[state.trigger.pad]);
        if (fx) void player.pressPad(state.trigger.pad, fx.id, fx.sourceUrl);
      }
      if (state.preview.seq !== prev.preview.seq) {
        const fx = usableFx(state.preview.fxId);
        if (fx) void player.preview(fx.id, fx.sourceUrl);
      }
      if (state.stop.seq !== prev.stop.seq) player.stop(state.stop.pad);
    });
    // The FX library arrives after the pads are read, and the playlist can change what may be used: decode again then.
    const unsubscribeStore = useStore.subscribe((state, prev) => {
      if (state.volume !== prev.volume) setFallbackVolume(state.volume);
      if (state.fxLibrary !== prev.fxLibrary || state.activePlaylistTheme !== prev.activePlaylistTheme) syncPadSounds();
    });
    syncPadSounds();
    return () => {
      unsubscribeBoard();
      unsubscribeStore();
      player.stop();
    };
  }, []);
  return null;
}
