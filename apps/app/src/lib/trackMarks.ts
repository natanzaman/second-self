import type { Track } from "@second-self/shared";

/**
 * Before marking "today" on a track loaded earlier: the day to mark, or the
 * track as it is now when the journal's day has moved on since it was loaded
 * (a screen left open past midnight), in which case nothing is marked and the
 * screen shows the new day. Only when the phone's day differs from the one on
 * screen is the track loaded again; if the journal's day is still the same (a
 * phone in another zone, a clock that is off), the day on screen is marked.
 */
export async function checkDay(track: Track, phoneDay: string, load: () => Promise<Track>): Promise<{ moved: false; day: string } | { moved: true; track: Track }> {
  const shown = track.stats.today;
  if (phoneDay === shown) return { moved: false, day: shown };
  const fresh = await load();
  return fresh.stats.today === shown ? { moved: false, day: shown } : { moved: true, track: fresh };
}
