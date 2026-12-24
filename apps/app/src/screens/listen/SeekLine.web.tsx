import { duration } from "../../lib/dates";
import { useTheme } from "../../theme";
import type { SeekLineProps } from "./SeekLine.types";

/** Where it is in the recording: the browser's own slider, so it drags and takes the arrow keys. */
export function SeekLine({ at, length, onSeek }: SeekLineProps) {
  const { colors } = useTheme();
  return (
    <input
      type="range"
      data-testid="listen-seek"
      aria-label="Position in the recording"
      aria-valuetext={`${duration(at)} of ${duration(length ?? 0)}`}
      min={0}
      max={length ?? 1}
      step={100}
      value={length === null ? 0 : Math.min(at, length)}
      disabled={length === null}
      onChange={(event) => onSeek(Number(event.target.value))}
      style={{ display: "block", width: "100%", height: 36, margin: 0, accentColor: colors.ink, cursor: "pointer" }}
    />
  );
}
