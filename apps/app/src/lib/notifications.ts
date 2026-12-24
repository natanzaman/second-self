import type { Track } from "@second-self/shared";
import { addDays, plannedOn, weekStart } from "./tracks";

// The pure parts of notifications on the phone, kept apart from Expo so they
// can be checked without one.

function trackIdIn(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const id = (value as { track_id?: unknown }).track_id;
  return typeof id === "number" && Number.isInteger(id) ? id : null;
}

/**
 * Where a tapped notification leads: a track's nudge to its page, anything
 * else to Today. `data` is the notification's content.data: for a push from
 * the server, expo-notifications on iOS makes that only the payload's `body`
 * (where the server puts the ids); for a local one, the data it was set with.
 * `payload` is the push's whole payload (the trigger's), read when data is
 * empty.
 */
export function tapTarget(data: unknown, payload: unknown): string {
  const id = trackIdIn(data) ?? (payload && typeof payload === "object" ? trackIdIn((payload as { body?: unknown }).body) ?? trackIdIn(payload) : null);
  return id === null ? "/today" : `/tracks/${id}`;
}

export interface PlannedNudge {
  identifier: string;
  track_id: number;
  title: string;
  /** Shown under the title. */
  cue: string | null;
  day: string;
  /** The nudge time on that day, on the phone's clock. */
  at: Date;
}

/** How many days ahead the phone sets nudges for. */
const DAYS_AHEAD = 7;

function onDay(day: string, time: string): Date {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  return new Date(year, month - 1, date, hours, minutes);
}

/**
 * The track nudges a phone sets as local notifications when the server cannot
 * push to it: the same rule the server's nudges follow (an active daily or
 * weekly track with a nudge time, on a day it asks something of and is not yet
 * kept), for the journal's today and the days after it. Today comes from the
 * track's stats; the days after are taken as nothing marked yet, and the list
 * is set again whenever a track is marked or changed.
 */
export function plannedNudges(tracks: Track[], now: Date): PlannedNudge[] {
  const nudges: PlannedNudge[] = [];
  for (const track of tracks) {
    const stats = track.stats;
    if (track.status !== "active" || !track.nudge_time || (stats.kind !== "daily" && stats.kind !== "weekly")) continue;
    const today = stats.today;
    for (let offset = 0; offset < DAYS_AHEAD; offset += 1) {
      const day = addDays(today, offset);
      let due: boolean;
      if (offset === 0) due = stats.due_today && stats.today_state !== "kept";
      else if (day < track.started_on) due = false;
      else if (stats.kind === "daily") due = true;
      else if (track.days_of_week) due = plannedOn(track, day);
      // A weekly count: the rest of this week while short of it, and every day of the next.
      else due = weekStart(day) !== weekStart(today) || stats.week_count < stats.week_target;
      if (!due) continue;
      const at = onDay(day, track.nudge_time);
      if (at.getTime() <= now.getTime()) continue;
      nudges.push({ identifier: `track-${track.id}-${day}`, track_id: track.id, title: track.title, cue: track.cue ?? null, day, at });
    }
  }
  return nudges.sort((a, b) => a.at.getTime() - b.at.getTime());
}
