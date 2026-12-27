"use client";

import { useEffect } from "react";
import { useStore } from "@/lib/store";
import { useDjBoard } from "@/lib/djBoardStore";
import { createPadPlayer, type PadAudioContext } from "@/lib/padPlayer";
import { createPlatterPlayer, type PlatterAudioContext } from "@/lib/platterPlayer";
import { setPlatterPlayer } from "@/lib/platterBridge";
import { synthesizeRecord } from "@/lib/scratchPlatter";
import { createRecordLoader } from "@/lib/recordLoader";
import { useDjMoves } from "@/lib/djMovesStore";
import { getPadOutput, setFallbackVolume } from "@/lib/padOutput";
import { isHalloweenFx } from "@/lib/fxAffinity";
import { SPOOKY_FX_BASE_GAIN } from "@/lib/spookyFx";
import { scaledFxGain } from "@/lib/layerMix";
import { SETTLE_INTERRUPTION_EVENT } from "@/lib/backgroundAudio";

/**
 * The sound of the DJ board. Renders nothing; always mounted (the deck engine is only there while a song is loaded, and the pads must work without one). It makes the pad player
 * (lib/padPlayer.ts), decodes the sounds on pads ahead of their first press, and plays a pad's sound each time the board's store says it was pressed, through the deck engine's master
 * graph when there is one and its own output otherwise (lib/padOutput.ts). It touches nothing the Auto DJ does: its FX, scratches and transitions run exactly as before, and the pads
 * sound on top of them.
 */
export function DjBoardAudio() {
  useEffect(() => {
    const decodeUrl = async (url: string) => {
      const output = getPadOutput();
      if (!output) throw new Error("no audio");
      const res = await fetch(url);
      if (!res.ok) throw new Error(`FX fetch failed (${res.status})`);
      return output.ctx.decodeAudioData(await res.arrayBuffer());
    };
    // Trying a sound after a call paused the music must not bring the song back with it.
    const onWake = () => window.dispatchEvent(new Event(SETTLE_INTERRUPTION_EVENT));
    const player = createPadPlayer({
      getContext: () => (getPadOutput()?.ctx as unknown as PadAudioContext | undefined) ?? null,
      getDestination: () => getPadOutput()?.master ?? null,
      getLevel: () => scaledFxGain(SPOOKY_FX_BASE_GAIN, useStore.getState().fxLevel),
      decode: decodeUrl,
      onWake,
    });
    // The turntable disc: its own voice, on the same output as the pads. Handed to the disc on the board through platterBridge. Its volume is the Settings "Scratch volume" (the person's own scratch follows
    // the same slider as the Auto DJ's), read on every move so the slider applies at once.
    const platter = createPlatterPlayer({
      getContext: () => (getPadOutput()?.ctx as unknown as PlatterAudioContext | undefined) ?? null,
      getDestination: () => getPadOutput()?.master ?? null,
      getLevel: () => {
        const moves = useDjMoves.getState();
        moves.load(); // the saved settings are read once, the first time they are needed
        return moves.settings.scratchVolume;
      },
      onWake,
    });
    setPlatterPlayer(platter);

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

    /** The record on the disc: the FX sound dropped on it (while the playlist may use it), else the built-in one (lib/recordLoader.ts, which also tells the board what is really on the disc). Loaded once the board is open, like the pads' sounds. */
    const records = createRecordLoader({
      decode: async (url) => {
        const buffer = await decodeUrl(url);
        return { channels: Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)), sampleRate: buffer.sampleRate };
      },
      builtIn: () => {
        const output = getPadOutput();
        return output ? { samples: synthesizeRecord(output.ctx.sampleRate), sampleRate: output.ctx.sampleRate } : null;
      },
      setRecord: (samples, sampleRate) => platter.setRecord(samples, sampleRate),
      onStatus: (inUse, status) => useDjBoard.getState().setRecordStatus(inUse, status),
    });
    const syncRecord = () => {
      const board = useDjBoard.getState();
      if (!board.open) return;
      const fx = usableFx(board.record);
      void records.sync(fx ? { id: fx.id, url: fx.sourceUrl } : null);
    };

    setFallbackVolume(useStore.getState().volume);
    const unsubscribeBoard = useDjBoard.subscribe((state, prev) => {
      if (prev.open && !state.open) {
        player.stop(); // closing the board stops what it started: a long sound must not play on with nothing on screen to stop it
        platter.stop();
      }
      if (state.pads !== prev.pads || state.open !== prev.open) syncPadSounds();
      if (state.record !== prev.record || state.open !== prev.open) syncRecord();
      if (state.trigger.seq !== prev.trigger.seq) {
        const fx = usableFx(state.pads[state.trigger.pad]);
        if (fx) void player.pressPad(state.trigger.pad, fx.id, fx.sourceUrl);
      }
      if (state.preview.seq !== prev.preview.seq) {
        const fx = usableFx(state.preview.fxId);
        if (fx) void player.preview(fx.id, fx.sourceUrl);
      }
      if (state.stop.seq !== prev.stop.seq) {
        player.stop(state.stop.pad);
        if (state.stop.pad == null) platter.stop();
      }
    });
    // The FX library arrives after the pads are read, and the playlist can change what may be used: decode again then.
    const unsubscribeStore = useStore.subscribe((state, prev) => {
      if (state.volume !== prev.volume) setFallbackVolume(state.volume);
      if (state.fxLibrary !== prev.fxLibrary || state.activePlaylistTheme !== prev.activePlaylistTheme) {
        syncPadSounds();
        syncRecord();
      }
    });
    syncPadSounds();
    syncRecord();
    return () => {
      unsubscribeBoard();
      unsubscribeStore();
      player.stop();
      platter.stop();
      setPlatterPlayer(null);
    };
  }, []);
  return null;
}
