import type { DayCell, DayState, Track, TrackDay } from "@second-self/shared";

// What the Tracks screens work out from what the journal sends: the line that
// says a track's shape, the week strip, the month grid, the sections of the
// Tracks tab and today's tally. Pure, so it is checked without a phone or a
// browser (test/tracks.test.ts).
//
// Days are "YYYY-MM-DD" in the owner's time zone, and "today" is always the
// journal's (`track.stats.today`), never this device's clock. Weeks start on Monday.

const DAY_MS = 86_400_000;

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** 1 Monday .. 7 Sunday. */
export function isoWeekday(day: string): number {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

export function weekStart(day: string): string {
  return addDays(day, 1 - isoWeekday(day));
}

/** "2026-12" for a day. */
export const monthOf = (day: string): string => day.slice(0, 7);

/** The month `count` months after "YYYY-MM". */
export function addMonths(month: string, count: number): string {
  const [year, number] = month.split("-").map(Number);
  const index = year * 12 + (number - 1) + count;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function monthDays(month: string): { first: string; last: string } {
  const first = `${month}-01`;
  return { first, last: addDays(`${addMonths(month, 1)}-01`, -1) };
}

export const WEEKDAY_LETTERS = ["M", "T", "W", "T", "F", "S", "S"] as const;
export const WEEKDAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

/** "8", "2.5": an amount without trailing zeros. */
export function numberText(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/** "8 glasses", or "8" with no unit. */
export function amountText(value: number, unit: string | null): string {
  return unit ? `${numberText(value)} ${unit}` : numberText(value);
}

export const SHAPE_NAMES = { daily: "Every day", weekly: "Certain days", avoid: "Stop doing", goal: "Goal" } as const;

/** One line for a track's shape: "Every day", "Mon, Wed, Fri", "3 times a week", "Stop doing", "8 glasses a day". */
export function shapeText(track: Pick<Track, "kind" | "days_of_week" | "times_per_week" | "target_per_day" | "unit">): string {
  const count = track.target_per_day !== null ? `${amountText(track.target_per_day, track.unit)} a day` : null;
  switch (track.kind) {
    case "daily":
      return count ?? "Every day";
    case "avoid":
      return "Stop doing";
    case "goal":
      return "Goal";
    case "weekly": {
      let days: string;
      if (track.days_of_week) {
        const list = [...track.days_of_week].sort((a, b) => a - b);
        days = list.length === 7 ? "Every day" : list.join(",") === "1,2,3,4,5" ? "Weekdays" : list.join(",") === "6,7" ? "Weekends" : list.map((day) => WEEKDAY_SHORT[day - 1]).join(", ");
      } else {
        const times = track.times_per_week ?? 1;
        days = times === 1 ? "Once a week" : times === 2 ? "Twice a week" : `${times} times a week`;
      }
      return count ? `${days}, ${count}` : days;
    }
  }
}

/** How a day looks on a strip or in the grid. */
export type CellState =
  /** Kept: marked, or a counted day that reached its target, or an avoid day with no slip. */
  | "kept"
  /** An avoid day marked slipped. */
  | "slipped"
  /** A day that asked something, now past, not kept. */
  | "missed"
  /** Today, asking something, not kept yet. */
  | "open"
  /** A day that asks nothing (a weekly track's other days, a goal's days). */
  | "rest"
  /** After today. */
  | "ahead"
  /** Before the track started. */
  | "before";

export interface DayMark {
  state: DayState | null;
  amount: number | null;
}

/** Whether a weekly track on set days plans this weekday. Other shapes plan every day. */
export function plannedOn(track: Pick<Track, "kind" | "days_of_week">, day: string): boolean {
  if (track.kind === "weekly" && track.days_of_week) return track.days_of_week.includes(isoWeekday(day) as never);
  return track.kind !== "goal";
}

/** A day of a track as it should be drawn, from its mark (if any). */
export function cellState(track: Pick<Track, "kind" | "days_of_week" | "times_per_week" | "target_per_day" | "started_on">, day: string, mark: DayMark | undefined, today: string): CellState {
  if (day > today) return "ahead";
  if (day < track.started_on) return "before";
  if (track.kind === "avoid") return mark?.state === "slipped" ? "slipped" : "kept";
  if (track.kind === "goal") return "rest";
  const kept = track.target_per_day !== null ? (mark?.amount ?? 0) >= track.target_per_day : mark?.state === "kept";
  if (kept) return "kept";
  // A count a week asks nothing of any one day; set days ask only of themselves.
  if (track.kind === "weekly" && !plannedOn(track, day)) return "rest";
  if (track.kind === "weekly" && track.times_per_week !== null) return day === today ? "open" : "rest";
  return day === today ? "open" : "missed";
}

/** The marks a track's stats carry for its last 14 days, by day. */
export function recentMarks(track: Track): Map<string, DayMark> {
  return new Map(lastDays(track).map((cell) => [cell.day, { state: cell.state, amount: cell.amount }]));
}

/** The last 14 days the stats carry (none for a goal). */
function lastDays(track: Track): DayCell[] {
  return track.stats.kind === "goal" ? [] : track.stats.last_14;
}

export function marksOf(days: TrackDay[]): Map<string, DayMark> {
  return new Map(days.map((day) => [day.day, { state: day.state, amount: day.amount }]));
}

export interface StripDay {
  day: string;
  letter: string;
  /** A planned day of a weekly track on set days. */
  planned: boolean;
  today: boolean;
  state: CellState;
}

/** This week, Monday to Sunday, for a weekly track's strip. */
export function weekStrip(track: Track): StripDay[] {
  const today = track.stats.today;
  const marks = recentMarks(track);
  const monday = weekStart(today);
  return WEEKDAY_LETTERS.map((letter, index) => {
    const day = addDays(monday, index);
    return { day, letter, planned: track.days_of_week ? plannedOn(track, day) : false, today: day === today, state: cellState(track, day, marks.get(day), today) };
  });
}

/** The last 14 days of a daily or avoid track, oldest first. */
export function recentStrip(track: Track): { day: string; state: CellState }[] {
  const today = track.stats.today;
  const marks = recentMarks(track);
  return lastDays(track).map((cell) => ({ day: cell.day, state: cellState(track, cell.day, marks.get(cell.day), today) }));
}

export interface GridCell {
  day: string;
  /** Day of the month. */
  number: number;
  state: CellState;
  today: boolean;
  /** Today or earlier, from the start: a mark can be set or cleared. */
  markable: boolean;
  amount: number | null;
}

/** A month as weeks from Monday; the days before the 1st and after the last are null. */
export function monthGrid(track: Track, month: string, marks: Map<string, DayMark>): (GridCell | null)[][] {
  const today = track.stats.today;
  const { first, last } = monthDays(month);
  const weeks: (GridCell | null)[][] = [];
  let week: (GridCell | null)[] = Array.from({ length: isoWeekday(first) - 1 }, () => null);
  for (let day = first; day <= last; day = addDays(day, 1)) {
    const mark = marks.get(day);
    week.push({
      day,
      number: Number(day.slice(8, 10)),
      state: cellState(track, day, mark, today),
      today: day === today,
      markable: day <= today && day >= track.started_on,
      amount: mark?.amount ?? null,
    });
    if (week.length === 7) {
      weeks.push(week);
      week = [];
    }
  }
  if (week.length > 0) weeks.push([...week, ...Array.from({ length: 7 - week.length }, () => null)]);
  return weeks;
}

export interface Sections {
  /** Active, started, asking something of today. */
  today: Track[];
  /** Active weekly tracks that ask nothing of today, and tracks not started yet. */
  later: Track[];
  goals: Track[];
  /** Paused and done. */
  resting: Track[];
  archived: Track[];
}

/** The Tracks tab's sections, for one group (null: all groups). */
export function sections(tracks: Track[], group: number | null): Sections {
  const shown = group === null ? tracks : tracks.filter((track) => track.group_id === group);
  const active = shown.filter((track) => track.status === "active");
  return {
    today: active.filter((track) => track.kind !== "goal" && track.stats.due_today),
    later: active.filter((track) => track.kind !== "goal" && !track.stats.due_today),
    goals: active.filter((track) => track.kind === "goal"),
    resting: shown.filter((track) => track.status === "paused" || track.status === "done"),
    archived: shown.filter((track) => track.status === "archived"),
  };
}

/** Whether today is kept: ticked or counted to its target. An avoid day is not kept until it is over. */
export function keptToday(track: Track): boolean {
  return (track.stats.kind === "daily" || track.stats.kind === "weekly") && track.stats.today_state === "kept";
}

/** "1 of 3 kept" over the tracks due today. */
export function tally(tracks: Track[]): { kept: number; due: number } {
  return { kept: tracks.filter(keptToday).length, due: tracks.length };
}

/** Today's amount on a counted track, or null. */
export function todayAmount(track: Track): number | null {
  const stats = track.stats;
  return stats.kind === "daily" || stats.kind === "weekly" ? stats.today_amount : null;
}

/**
 * An avoid track's run, today included: "1 day", "23 days". The same count as
 * its best run, so the two can stand side by side.
 */
export function runDays(run: number): string {
  return run === 1 ? "1 day" : `${run} days`;
}

/** "12 day streak", "23 days without a slip", "This week 1 of 3": the line under a track. */
export function standingText(track: Track): string {
  const stats = track.stats;
  switch (stats.kind) {
    case "daily":
      return stats.current_streak === 0 ? (stats.best_streak > 0 ? `Best streak ${stats.best_streak} ${stats.best_streak === 1 ? "day" : "days"}` : "No streak yet") : `${stats.current_streak} day streak`;
    case "avoid":
      return `${runDays(stats.current_run)} without a slip`;
    case "weekly":
      return `This week ${stats.week_count} of ${stats.week_target}`;
    case "goal":
      return stats.steps_total === 0 ? "No steps yet" : `${stats.steps_done} of ${stats.steps_total} steps`;
  }
}

/** "130 days left", "Due today", "12 days past", or null with no target date. */
export function daysLeftText(daysLeft: number | null): string | null {
  if (daysLeft === null) return null;
  if (daysLeft === 0) return "Due today";
  if (daysLeft < 0) return `${-daysLeft} ${daysLeft === -1 ? "day" : "days"} past`;
  return `${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`;
}

/** A typed amount as a number, or null when it is not one (empty, negative, not a number). */
export function parseAmount(text: string): number | null {
  const cleaned = text.trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) && value <= 1_000_000 ? value : null;
}
