import type { MarkTrackDayRequest, Track, TrackDayResult, TrackDetail } from "@second-self/shared";
import { useCallback, useRef, useState } from "react";
import { api } from "../../lib/api";
import { today as phoneToday } from "../../lib/dates";
import { syncLocalReminders } from "../../lib/localReminders";
import { checkDay } from "../../lib/trackMarks";
import { failureText } from "../SuggestionBlock";

/**
 * Marking a track's day from a list. Marks go to the journal one at a time,
 * each after the last has answered, so quick taps land in order; the track
 * comes back with its stats and replaces the one on screen. A failure stays on
 * that track's card until its next mark.
 *
 * Marking "today" first checks the day: when the phone has moved to a new day
 * since the list was loaded and the journal has too, nothing is marked and
 * `onDayMoved` loads the list again, so yesterday is never marked by mistake.
 */
export function useMarks(onTrack: (track: Track, result: TrackDayResult) => void, onDayMoved: () => void) {
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [busy, setBusy] = useState<Record<number, boolean>>({});
  const [problems, setProblems] = useState<Record<number, string | null>>({});

  const mark = useCallback(
    (track: Track, body: MarkTrackDayRequest, chosenDay?: string): Promise<boolean> => {
      setBusy((current) => ({ ...current, [track.id]: true }));
      const next = queue.current.then(async () => {
        try {
          let day = chosenDay;
          if (day === undefined) {
            const checked = await checkDay(track, phoneToday(), async () => (await api<TrackDetail>(`/api/tracks/${track.id}`)).track);
            if (checked.moved) {
              setProblems((current) => ({ ...current, [track.id]: null }));
              onDayMoved();
              return false;
            }
            day = checked.day;
          }
          const result = await api<TrackDayResult>(`/api/tracks/${track.id}/days/${day}`, { method: "PUT", body });
          setProblems((current) => ({ ...current, [track.id]: null }));
          onTrack(result.track, result);
          // A kept day takes back the phone's own nudge for it.
          if (track.nudge_time) void syncLocalReminders();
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
    [onTrack, onDayMoved],
  );

  return { mark, busy, problems };
}

/** The list with one track replaced. */
export function replaced(tracks: Track[], track: Track): Track[] {
  return tracks.map((item) => (item.id === track.id ? track : item));
}
