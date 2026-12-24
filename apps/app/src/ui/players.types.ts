import type { Ref } from "react";

/** What the entry screen needs from a player: jump to a moment and play. */
export interface PlayerHandle {
  seek(ms: number): void;
}

export interface PlayerProps {
  url: string;
  ref?: Ref<PlayerHandle>;
}

/** What a player with no controls of its own tells the screen that draws them. */
export interface TrackEvents {
  onTime(ms: number): void;
  onLength(ms: number): void;
  onEnded(): void;
  /** Something else stopped it: a phone call, headphones pulled out, a media key. */
  onStopped(): void;
  /** The recording could not be loaded or went away, often because its link ran out. */
  onProblem(): void;
}

/** One player used for one recording after another, so the browser goes on allowing it to start by itself. */
export interface TrackPlayer {
  /** Puts a recording in place of the last one and plays it from `at`. */
  load(url: string, options: { at: number; rate: number }): void;
  play(): void;
  pause(): void;
  seek(ms: number): void;
  setRate(rate: number): void;
  /** Stops, and gives the speaker back. */
  stop(): void;
}
