import type { MarkTrackDayRequest, Track, TrackDayResult } from "@second-self/shared";
import { useCallback, useRef, useState } from "react";
import { api } from "../../lib/api";
import { failureText } from "../SuggestionBlock";

/**
 * Marking a track's day from a list. Marks go to the journal one at a time,
 * each after the last has answered, so quick taps land in order; the track
 * comes back with its stats and replaces the one on screen. A failure stays on
 * that track's card until its next mark.
 */
export function useMarks(onTrack: (track: Track, result: TrackDayResult) => void) {
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [busy, setBusy] = useState<Record<number, boolean>>({});
  const [problems, setProblems] = useState<Record<number, string | null>>({});

  const mark = useCallback(
    (track: Track, body: MarkTrackDayRequest, day: string = track.stats.today): Promise<boolean> => {
      setBusy((current) => ({ ...current, [track.id]: true }));
      const next = queue.current.then(async () => {
        try {
          const result = await api<TrackDayResult>(`/api/tracks/${track.id}/days/${day}`, { method: "PUT", body });
          setProblems((current) => ({ ...current, [track.id]: null }));
          onTrack(result.track, result);
          return true;
        } catch (error) {
          setProblems((current) => ({ ...current, [track.id]: failureText(error) }));
          return false;
        } finally {
          setBusy((current) => ({ ...current, [track.id]: false }));
        }
      });
      queue.current = next;
      return next;
    },
    [onTrack],
  );

  return { mark, busy, problems };
}

/** The list with one track replaced. */
export function replaced(tracks: Track[], track: Track): Track[] {
  return tracks.map((item) => (item.id === track.id ? track : item));
}
