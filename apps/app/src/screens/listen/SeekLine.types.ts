export interface SeekLineProps {
  at: number;
  /** Null until it is known; there is nowhere to jump to before then. */
  length: number | null;
  onSeek(ms: number): void;
}
