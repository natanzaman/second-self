import type { Ref } from "react";

/** What the entry screen needs from a player: jump to a moment and play. */
export interface PlayerHandle {
  seek(ms: number): void;
}

export interface PlayerProps {
  url: string;
  ref?: Ref<PlayerHandle>;
}
