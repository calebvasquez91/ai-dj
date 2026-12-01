// Hands the turntable disc's player (made once by components/DjBoardAudio.tsx, which is always mounted) to the disc on the DJ board (components/Turntable.tsx), which is only on screen while the board is
// open. A plain module value, not state: a hand turning the disc sends a move every few milliseconds and none of them should cause a render.
import type { PlatterPlayer } from "@/lib/platterPlayer";

let current: PlatterPlayer | null = null;

export function setPlatterPlayer(player: PlatterPlayer | null): void {
  current = player;
}

export function getPlatterPlayer(): PlatterPlayer | null {
  return current;
}
