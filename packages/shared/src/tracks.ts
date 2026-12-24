import { z } from "zod";
import { isoDate } from "./dates";
import type { ISODate, ISODateTime } from "./domain";
import type { Task } from "./phase2";

// Tracks: things you keep track of over time.
//
// Every track has one of four shapes:
//   daily   do it every day. A day is kept when you mark it kept, or, with a
//           daily count (target_per_day + unit, "8 glasses"), when its amount
//           reaches the target.
//   avoid   stop doing something. Every day from the start is kept unless you
//           mark it slipped.
//   weekly  on set days of the week (days_of_week, ISO 1 = Monday .. 7 = Sunday),
//           or a number of times a week (times_per_week, 1 to 7): exactly one
//           of the two. A daily count works as for daily.
//   goal    something long-term: an optional target day, an optional target
//           value (progress is the sum of the days' amounts), and steps, which
//           are ordinary tasks linked to the track.
//
// Days are days in your own time zone; weeks start on Monday. A track is never
// deleted: it is archived. Groups are labels you make; deleting one ungroups
// its tracks. A daily or weekly track with a nudge time is sent a notification
// (its title, and its cue when it has one) at that time on a day it is due and
// not yet kept. A cue is your own words for when you will do it ("after my
// morning coffee"), or, for something you are stopping, what you do instead.
// Nothing suggests one; a goal has none.

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");

export const TRACK_KINDS = ["daily", "avoid", "weekly", "goal"] as const;
export type TrackKind = (typeof TRACK_KINDS)[number];

export const TRACK_STATUSES = ["active", "paused", "done", "archived"] as const;
export type TrackStatus = (typeof TRACK_STATUSES)[number];

export const DAY_STATES = ["kept", "slipped"] as const;
export type DayState = (typeof DAY_STATES)[number];

/** Who marked a day: you, or an entry that said so for certain (or that you confirmed). */
export const DAY_SOURCES = ["you", "entry"] as const;
export type DaySource = (typeof DAY_SOURCES)[number];

/** ISO weekday: 1 Monday .. 7 Sunday. */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface TrackGroup {
  id: number;
  name: string;
  /** Lowest first. */
  position: number;
  created_at: ISODateTime;
}

/** One marked day of a track. A day with nothing marked has no row. */
export interface TrackDay {
  day: ISODate;
  /**
   * kept or slipped. With a daily count, worked out from the amount: kept once
   * it reaches the target, otherwise null. A goal's days carry only an amount.
   */
  state: DayState | null;
  amount: number | null;
  note: string | null;
  source: DaySource;
  moment_id: number | null;
  /** The passage that said so, when an entry marked the day (source "entry"). */
  moment: { moment_id: number; entry_id: number; quote: string } | null;
}

/** A day as the stats see it: an avoid day with no mark is kept. */
export interface DayCell {
  day: ISODate;
  state: DayState | null;
  amount: number | null;
}

interface StatsBase {
  /** Today in your time zone, the day these were worked out for. */
  today: ISODate;
  /**
   * Whether the track asks something of today: active, started, and
   *   daily, avoid  every day
   *   weekly        a planned day (days_of_week), or the week's count not yet
   *                 reached before today (times_per_week)
   *   goal          never (its steps are tasks, due on their own days)
   */
  due_today: boolean;
}

export interface DailyStats extends StatsBase {
  kind: "daily";
  /** Kept days in a row ending today, or yesterday while today is still unmarked. */
  current_streak: number;
  best_streak: number;
  kept_last_30: number;
  today_state: DayState | null;
  today_amount: number | null;
  /** The last 14 days, oldest first. */
  last_14: DayCell[];
}

export interface AvoidStats extends StatsBase {
  kind: "avoid";
  /** Days in a row without a slip, today included (0 after a slip today). */
  current_run: number;
  /** Days since the last slip, or since the start when there has been none. */
  days_since_slip: number;
  best_run: number;
  slips_last_30: number;
  /** "kept" unless today is marked slipped (null before the start). */
  today_state: DayState | null;
  last_14: DayCell[];
}

export interface WeeklyStats extends StatsBase {
  kind: "weekly";
  /** Monday of this week. */
  week_start: ISODate;
  /** Kept days so far this week. */
  week_count: number;
  /** The planned days (days_of_week) or times_per_week. */
  week_target: number;
  /** A planned day (days_of_week), or one that still counts toward the week (times_per_week). */
  planned_today: boolean;
  /**
   * In planned days kept in a row (days_of_week), or in weeks in a row that
   * reached times_per_week (times_per_week). Today unmarked, or the week in
   * progress not yet reached, never breaks it.
   */
  current_streak: number;
  best_streak: number;
  streak_unit: "days" | "weeks";
  today_state: DayState | null;
  today_amount: number | null;
  last_14: DayCell[];
}

export interface GoalStats extends StatsBase {
  kind: "goal";
  /** Steps are the track's tasks; dropped ones do not count. */
  steps_done: number;
  steps_total: number;
  /** steps_done / steps_total, or null with no steps. */
  progress: number | null;
  /** The oldest open step. */
  next_step: { id: number; title: string; due_on: ISODate | null } | null;
  /** The sum of the days' amounts. */
  value_total: number;
  target_value: number | null;
  /** Days from today to target_date (negative once past), or null. */
  days_left: number | null;
}

export type TrackStats = DailyStats | AvoidStats | WeeklyStats | GoalStats;

export interface Track {
  id: number;
  kind: TrackKind;
  title: string;
  group_id: number | null;
  notes: string | null;
  started_on: ISODate;
  status: TrackStatus;
  /** "HH:MM" in your time zone. Daily and weekly tracks are nudged then on a due day not yet kept. */
  nudge_time: string | null;
  /** When you will do it, or (avoid) what you do instead, in your own words. Never on a goal. */
  cue: string | null;
  /** Daily count (daily, weekly): kept once a day's amount reaches it. */
  target_per_day: number | null;
  /** What the amounts count: "glasses", "pages", "km". */
  unit: string | null;
  /** Weekly on set days: ISO weekdays, ascending. */
  days_of_week: IsoWeekday[] | null;
  /** Weekly by count. */
  times_per_week: number | null;
  /** Goal: the day it is meant to be reached by. */
  target_date: ISODate | null;
  /** Goal: the total the days' amounts are working toward. */
  target_value: number | null;
  /** The goal suggestion it came from, and that goal's core memory. */
  suggestion_id: number | null;
  core_memory_id: number | null;
  stats: TrackStats;
  created_at: ISODateTime;
  updated_at: ISODateTime;
}

// --- the shape rules, shared by create, update and the server ---------------------

/** The fields whose meaning depends on the shape. */
export interface TrackShapeFields {
  cue?: string | null;
  target_per_day?: number | null;
  unit?: string | null;
  days_of_week?: number[] | null;
  times_per_week?: number | null;
  target_date?: string | null;
  target_value?: number | null;
}

/**
 * What is wrong with a shape's fields, as (field, sentence) pairs; empty when
 * nothing is. The API checks a new track with it, and the result of a change.
 */
export function trackShapeProblems(kind: TrackKind, fields: TrackShapeFields): { field: keyof TrackShapeFields; message: string }[] {
  const problems: { field: keyof TrackShapeFields; message: string }[] = [];
  const has = (value: unknown) => value !== null && value !== undefined;
  const notFor = (field: keyof TrackShapeFields, what: string) => {
    if (has(fields[field])) problems.push({ field, message: `${kind === "avoid" ? "An" : "A"} ${kind} track has no ${what}.` });
  };

  if (kind !== "weekly") {
    notFor("days_of_week", "days of the week");
    notFor("times_per_week", "times a week");
  }
  if (kind !== "goal") {
    notFor("target_date", "target date");
    notFor("target_value", "target value");
  }
  if (kind === "avoid" || kind === "goal") notFor("target_per_day", "daily count");
  if (kind === "goal") notFor("cue", "cue");

  if (kind === "weekly") {
    const days = has(fields.days_of_week);
    const times = has(fields.times_per_week);
    if (days === times) problems.push({ field: days ? "times_per_week" : "days_of_week", message: "A weekly track has either days of the week or a number of times a week, one of the two." });
  }
  if (has(fields.days_of_week)) {
    const days = fields.days_of_week!;
    if (days.length === 0 || days.some((day) => !Number.isInteger(day) || day < 1 || day > 7) || new Set(days).size !== days.length) {
      problems.push({ field: "days_of_week", message: "Days of the week are 1 (Monday) to 7 (Sunday), each once, at least one." });
    }
  }
  if (has(fields.unit) && !has(fields.target_per_day) && !has(fields.target_value)) {
    problems.push({ field: "unit", message: "A unit goes with a daily count or a target value." });
  }
  return problems;
}

const positive = z.number().positive().max(1_000_000);
const title = z.string().trim().min(1).max(200);
const notes = z.string().max(5000).nullable();
const unit = z.string().trim().min(1).max(40).nullable();
/** Blank clears it, as null does. */
const cue = z.string().trim().max(200).transform((value) => value || null).nullable();
const weekday = z.number().int().min(1).max(7);

const shapeFields = {
  cue: cue.optional(),
  target_per_day: positive.nullable().optional(),
  unit: unit.optional(),
  days_of_week: z.array(weekday).max(7).nullable().optional(),
  times_per_week: z.number().int().min(1).max(7).nullable().optional(),
  target_date: isoDate.nullable().optional(),
  target_value: positive.nullable().optional(),
};

/** POST /api/tracks -> { track } (201). started_on defaults to today in your time zone; from 2000 on, at most a year ahead. */
export const createTrackRequest = z
  .object({
    kind: z.enum(TRACK_KINDS),
    title,
    group_id: z.number().int().positive().nullable().optional(),
    notes: notes.optional(),
    started_on: isoDate.optional(),
    nudge_time: clockTime.nullable().optional(),
    ...shapeFields,
  })
  .superRefine((body, context) => {
    for (const problem of trackShapeProblems(body.kind, body)) context.addIssue({ code: "custom", path: [problem.field], message: problem.message, params: { shape: true } });
  });
export type CreateTrackRequest = z.input<typeof createTrackRequest>;

/**
 * PATCH /api/tracks/:id -> { track }. The shape (kind) stays as it is; null
 * clears a field. The result must still fit the shape. The start may move
 * (from 2000 on, at most a year ahead) but not past a marked day. Turning the
 * daily count on or off converts the marked days so none are lost.
 * Archiving is status "archived": tracks are never deleted.
 */
export const updateTrackRequest = z.object({
  title: title.optional(),
  started_on: isoDate.optional(),
  group_id: z.number().int().positive().nullable().optional(),
  notes: notes.optional(),
  nudge_time: clockTime.nullable().optional(),
  status: z.enum(TRACK_STATUSES).optional(),
  ...shapeFields,
});
export type UpdateTrackRequest = z.input<typeof updateTrackRequest>;

/**
 * PUT /api/tracks/:id/days/:day -> TrackDayResult. Marks one day (today or
 * earlier, not before the start).
 *   avoid           state "slipped", or null
 *   daily, weekly   state "kept", or null; with a daily count, send the amount
 *                   (state "kept" alone records the full target)
 *   goal            an amount; no state
 * What is not sent stays as it was, so a note alone keeps the mark. An
 * explicit state null clears the mark (and a counted day's or goal's amount,
 * unless one is sent); the day goes once mark, amount and note are all empty.
 */
export const markTrackDayRequest = z.object({
  state: z.enum(DAY_STATES).nullable().optional(),
  amount: z.number().min(0).max(1_000_000).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});
export type MarkTrackDayRequest = z.input<typeof markTrackDayRequest>;

export interface TrackDayResult {
  /** Null once cleared. */
  day: TrackDay | null;
  track: Track;
}

/** GET /api/tracks?status (default: active and paused; or one status, or "all") -> TrackList */
export interface TrackList {
  /** Lowest position first. */
  groups: TrackGroup[];
  /** Active before paused before done before archived, then oldest first. */
  tracks: Track[];
}

/** GET /api/tracks/:id?from&to (default: the last 35 days) -> TrackDetail */
export interface TrackDetail {
  track: Track;
  /** The marked days in the range, oldest first. */
  days: TrackDay[];
  /** A goal's steps: open first, then done, then dropped; oldest first in each. Empty for other shapes. */
  steps: Task[];
}

/** POST /api/tracks/:id/steps -> { task } (201). Goals only. Done and edits go through /api/tasks. */
export const createTrackStepRequest = z.object({
  title,
  due_on: isoDate.nullable().optional(),
});
export type CreateTrackStepRequest = z.input<typeof createTrackStepRequest>;

/** GET /api/track-groups -> { groups }. POST -> { group } (201). PATCH /:id -> { group }. DELETE /:id -> { groups } (its tracks are ungrouped). */
export const createTrackGroupRequest = z.object({
  name: z.string().trim().min(1).max(100),
  position: z.number().int().min(0).max(100_000).optional(),
});
export type CreateTrackGroupRequest = z.input<typeof createTrackGroupRequest>;

export const updateTrackGroupRequest = createTrackGroupRequest.partial();
export type UpdateTrackGroupRequest = z.input<typeof updateTrackGroupRequest>;
