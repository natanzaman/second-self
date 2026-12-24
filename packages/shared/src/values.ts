// The constants and plain functions the app needs at run time, free of zod.
//
// The app imports values from here ("@second-self/shared/values") and only
// types from "@second-self/shared": the root also carries the request schemas,
// and with them all of zod, which was most of what the web app downloaded.
// Nothing here may import zod, or a file that does (apps/app/test/shared-imports.test.ts).
// The files with the schemas re-export what is theirs, so the root has it all.

export { BACKUP_OVERDUE_HOURS, ENTRY_KIND_FOR_INPUT, ENTRY_KINDS } from "./domain";

// --- calendar days (./dates) --------------------------------------------------------

/** A real calendar day written "YYYY-MM-DD". */
export function isCalendarDate(value: unknown): value is string {
  // Year 0000 is not a day Postgres keeps (it has no year zero).
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  // Date.parse rolls 2026-02-31 over to March 3rd; a real day reads back the same.
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

// --- search (./api) -----------------------------------------------------------------

export const SEARCH_LIMIT = 40;

// --- core memories (./memories) ---------------------------------------------------

export const MEMORY_KINDS = ["identity", "interest", "goal", "habit", "relationship", "project", "opinion", "accomplishment", "blocker", "pattern"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/** The kinds in plain words, for the interface. */
export const MEMORY_KIND_NAMES: Record<MemoryKind, string> = {
  identity: "About you",
  interest: "Interest",
  goal: "Goal",
  habit: "Habit",
  relationship: "Relationship",
  project: "Project",
  opinion: "Opinion",
  accomplishment: "Something done",
  blocker: "In the way",
  pattern: "Pattern",
};

/**
 * Importance, from the spec:
 *   4 Defining    values, long-running dreams, closest people
 *   3 Active      live right now
 *   2 Background  true but quiet
 *   1 Passing     mentioned once or twice
 *   0 Archive     faded or replaced
 */
export const MEMORY_LEVELS = [4, 3, 2, 1, 0] as const;
export type MemoryLevel = (typeof MEMORY_LEVELS)[number];

export const MEMORY_LEVEL_NAMES: Record<MemoryLevel, string> = { 4: "Defining", 3: "Active", 2: "Background", 1: "Passing", 0: "Archive" };

// --- tracks (./tracks) ------------------------------------------------------------

export const TRACK_KINDS = ["daily", "avoid", "weekly", "goal"] as const;
export type TrackKind = (typeof TRACK_KINDS)[number];

/** The shapes a track offer can propose. A goal comes from a wish that keeps coming back, as a goal suggestion. */
export const TRACK_OFFER_KINDS = ["daily", "weekly", "avoid"] as const;
export type TrackOfferKind = (typeof TRACK_OFFER_KINDS)[number];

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
