import {
  TRACK_OFFER_KINDS,
  trackShapeProblems,
  type SuggestionProposal,
  type CreateTrackGroupRequest,
  type CreateTrackRequest,
  type CreateTrackStepRequest,
  type DayCell,
  type DaySource,
  type DayState,
  type IsoWeekday,
  type MarkTrackDayRequest,
  type Task,
  type Track,
  type TrackDay,
  type TrackDetail,
  type TrackGroup,
  type TrackKind,
  type TrackStats,
  type TrackStatus,
  type UpdateTrackGroupRequest,
  type UpdateTrackRequest,
} from "@second-self/shared";
import { sql } from "kysely";
import { db, type Db } from "../db";
import type { TaskRow, TrackDayRow, TrackGroupRow, TrackRow } from "../db/schema";
import { invalid, notFound } from "../errors";
import { createTask, inTransaction, presentTasks, rememberUndone } from "./actions";
import { addDays, isDate, localDate } from "./time";

// Tracks: things you keep track of over time (see packages/shared/src/tracks.ts
// for the four shapes). Every count here is worked out on read from the marked
// days, in your own time zone: a day is a day where you are, and a week starts
// on Monday. Nothing is ever deleted except a day's mark you clear yourself and
// a group (a label), whose tracks are then ungrouped.

const DAY_MS = 86_400_000;

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** ISO weekday of a day: 1 Monday .. 7 Sunday. */
export function isoWeekday(day: string): IsoWeekday {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return (weekday === 0 ? 7 : weekday) as IsoWeekday;
}

/** The Monday of the week a day falls in. */
export function weekStart(day: string): string {
  return addDays(day, 1 - isoWeekday(day));
}

const num = (value: string | null): number | null => (value === null ? null : Number(value));

// --- stats: pure, from a track's row, its marked days and its steps ---------------------

/** What the stats read of a track. */
export type StatsTrack = Pick<TrackRow, "kind" | "status" | "started_on" | "days_of_week" | "times_per_week" | "target_date"> & {
  target_per_day: number | null;
  target_value: number | null;
};

export interface StatsDay {
  day: string;
  state: string | null;
  amount: number | null;
}

export type StatsStep = Pick<TaskRow, "id" | "title" | "due_on" | "status">;

/**
 * The stats for one track as of `today` (a day in the owner's time zone).
 * Days outside started_on..today are ignored, except a goal's amounts, which
 * all count toward its total.
 */
export function trackStats(track: StatsTrack, days: StatsDay[], steps: StatsStep[], today: string): TrackStats {
  const start = track.started_on;
  const started = today >= start;
  const active = track.status === "active" && started;
  const byDay = new Map(days.map((row) => [row.day, row]));
  const counted = track.target_per_day !== null;

  /** A day kept: with a daily count, its amount reaching the target; otherwise marked kept. */
  const kept = (day: string): boolean => {
    if (day < start || day > today) return false;
    const row = byDay.get(day);
    if (!row) return false;
    return counted ? (row.amount ?? 0) >= track.target_per_day! : row.state === "kept";
  };
  const slipped = (day: string): boolean => day >= start && day <= today && byDay.get(day)?.state === "slipped";
  const amountOn = (day: string): number | null => byDay.get(day)?.amount ?? null;

  const cell = (day: string): DayCell => {
    if (track.kind === "avoid") return { day, state: day < start ? null : slipped(day) ? "slipped" : "kept", amount: null };
    return { day, state: kept(day) ? "kept" : null, amount: day >= start ? amountOn(day) : null };
  };
  const last14 = (): DayCell[] => Array.from({ length: 14 }, (_, index) => cell(addDays(today, index - 13)));

  switch (track.kind as TrackKind) {
    case "daily": {
      let current = 0;
      for (let day = kept(today) ? today : addDays(today, -1); kept(day); day = addDays(day, -1)) current += 1;
      let best = 0;
      let run = 0;
      for (let day = start; day <= today; day = addDays(day, 1)) {
        run = kept(day) ? run + 1 : 0;
        best = Math.max(best, run);
      }
      let last30 = 0;
      for (let offset = 0; offset < 30; offset += 1) if (kept(addDays(today, -offset))) last30 += 1;
      return {
        kind: "daily",
        today,
        due_today: active,
        current_streak: current,
        best_streak: best,
        kept_last_30: last30,
        today_state: kept(today) ? "kept" : null,
        today_amount: started ? amountOn(today) : null,
        last_14: last14(),
      };
    }

    case "avoid": {
      const slips = days.filter((row) => row.state === "slipped" && row.day >= start && row.day <= today).map((row) => row.day).sort();
      const lastSlip = slips.at(-1) ?? null;
      // A run is the unslipped days between two slips, or since the start, or up to today.
      let best = 0;
      let previous = addDays(start, -1);
      for (const slip of slips) {
        best = Math.max(best, daysBetween(previous, slip) - 1);
        previous = slip;
      }
      const current = started ? daysBetween(previous, today) : 0;
      best = Math.max(best, current);
      let last30 = 0;
      for (const slip of slips) if (daysBetween(slip, today) < 30) last30 += 1;
      return {
        kind: "avoid",
        today,
        due_today: active,
        current_run: current,
        days_since_slip: started ? daysBetween(lastSlip ?? start, today) : 0,
        best_run: best,
        slips_last_30: last30,
        today_state: !started ? null : slipped(today) ? "slipped" : "kept",
        last_14: last14(),
      };
    }

    case "weekly": {
      const monday = weekStart(today);
      const keptBetween = (from: string, to: string): number => {
        let count = 0;
        for (let day = from; day <= to; day = addDays(day, 1)) if (kept(day)) count += 1;
        return count;
      };
      const weekCount = keptBetween(monday, today);
      const planned = track.days_of_week;
      const target = planned ? planned.length : track.times_per_week!;
      let current = 0;
      let best = 0;

      if (planned) {
        const isPlanned = (day: string) => planned.includes(isoWeekday(day));
        // Back over the planned days; today unmarked is skipped, never a break.
        let day = today;
        if (isPlanned(today) && !kept(today)) day = addDays(today, -1);
        for (; day >= start; day = addDays(day, -1)) {
          if (!isPlanned(day)) continue;
          if (!kept(day)) break;
          current += 1;
        }
        let run = 0;
        for (let walk = start; walk <= today; walk = addDays(walk, 1)) {
          if (!isPlanned(walk)) continue;
          if (kept(walk)) run += 1;
          else if (walk !== today) run = 0;
          best = Math.max(best, run);
        }
      } else {
        // Whole weeks that reached the count; the week in progress counts once
        // it has, and never breaks the run while it has not.
        const reached = (mondayOf: string) => keptBetween(mondayOf, addDays(mondayOf, 6)) >= target;
        const first = weekStart(start);
        let week = monday;
        if (!reached(monday)) week = addDays(monday, -7);
        for (; week >= first; week = addDays(week, -7)) {
          if (!reached(week)) break;
          current += 1;
        }
        let run = 0;
        for (let walk = first; walk <= monday; walk = addDays(walk, 7)) {
          if (reached(walk)) run += 1;
          else if (walk !== monday) run = 0;
          best = Math.max(best, run);
        }
      }

      const plannedToday = planned ? planned.includes(isoWeekday(today)) : keptBetween(monday, addDays(today, -1)) < target;
      return {
        kind: "weekly",
        today,
        due_today: active && plannedToday,
        week_start: monday,
        week_count: weekCount,
        week_target: target,
        planned_today: started && plannedToday,
        current_streak: current,
        best_streak: best,
        streak_unit: planned ? "days" : "weeks",
        today_state: kept(today) ? "kept" : null,
        today_amount: started ? amountOn(today) : null,
        last_14: last14(),
      };
    }

    case "goal": {
      const counting = steps.filter((step) => step.status !== "dropped");
      const done = counting.filter((step) => step.status === "done").length;
      const next = steps.filter((step) => step.status === "open").sort((a, b) => a.id - b.id)[0];
      return {
        kind: "goal",
        today,
        due_today: false,
        steps_done: done,
        steps_total: counting.length,
        progress: counting.length ? done / counting.length : null,
        next_step: next ? { id: next.id, title: next.title, due_on: next.due_on } : null,
        value_total: days.reduce((sum, row) => sum + (row.amount ?? 0), 0),
        target_value: track.target_value,
        days_left: track.target_date ? daysBetween(today, track.target_date) : null,
      };
    }
  }
  throw new Error("Unknown track kind");
}

// --- presenting ------------------------------------------------------------------------

type DayMoment = TrackDay["moment"];

function presentDay(track: TrackRow, row: TrackDayRow, moments: Map<number, NonNullable<DayMoment>> = new Map()): TrackDay {
  const amount = num(row.amount);
  const target = num(track.target_per_day);
  // With a daily count the amount decides, so a changed target is read the same everywhere.
  const state = track.kind !== "goal" && target !== null ? ((amount ?? 0) >= target ? "kept" : null) : (row.state as DayState | null);
  const moment = row.source === "entry" && row.moment_id !== null ? (moments.get(row.moment_id) ?? null) : null;
  return { day: row.day, state, amount, note: row.note, source: row.source as DaySource, moment_id: row.moment_id, moment };
}

/** The passages behind days an entry marked: "from your journal", with the words. */
async function dayMoments(rows: TrackDayRow[], conn: Db): Promise<Map<number, NonNullable<DayMoment>>> {
  const ids = [...new Set(rows.filter((row) => row.source === "entry" && row.moment_id !== null).map((row) => row.moment_id!))];
  if (ids.length === 0) return new Map();
  const found = await conn.selectFrom("moments").select(["id", "entry_id", "text"]).where("id", "in", ids).execute();
  return new Map(found.map((moment) => [moment.id, { moment_id: moment.id, entry_id: moment.entry_id, quote: moment.text }]));
}

function statsTrack(row: TrackRow): StatsTrack {
  return { ...row, target_per_day: num(row.target_per_day), target_value: num(row.target_value) };
}

/** Tracks with their stats, as of `today`. */
export async function presentTracks(rows: TrackRow[], today: string, conn: Db = db()): Promise<Track[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const days = await conn.selectFrom("track_days").selectAll().where("track_id", "in", ids).orderBy("day").execute();
  const steps = await conn.selectFrom("tasks").select(["id", "title", "due_on", "status", "track_id"]).where("track_id", "in", ids).execute();
  return rows.map((row) => {
    const own = days.filter((day) => day.track_id === row.id).map((day) => ({ day: day.day, state: day.state, amount: num(day.amount) }));
    const ownSteps = steps.filter((step) => step.track_id === row.id);
    return {
      id: row.id,
      kind: row.kind as TrackKind,
      title: row.title,
      group_id: row.group_id,
      notes: row.notes,
      started_on: row.started_on,
      status: row.status as TrackStatus,
      nudge_time: row.nudge_time,
      cue: row.cue,
      target_per_day: num(row.target_per_day),
      unit: row.unit,
      days_of_week: row.days_of_week ? ([...row.days_of_week].sort((a, b) => a - b) as IsoWeekday[]) : null,
      times_per_week: row.times_per_week,
      target_date: row.target_date,
      target_value: num(row.target_value),
      suggestion_id: row.suggestion_id,
      core_memory_id: row.core_memory_id,
      stats: trackStats(statsTrack(row), own, ownSteps, today),
      created_at: row.created_at.toISOString(),
      updated_at: row.updated_at.toISOString(),
    };
  });
}

export const presentTrack = async (row: TrackRow, today: string, conn: Db = db()): Promise<Track> => (await presentTracks([row], today, conn))[0]!;

export function presentGroups(rows: TrackGroupRow[]): TrackGroup[] {
  return rows.map((row) => ({ id: row.id, name: row.name, position: row.position, created_at: row.created_at.toISOString() }));
}

// --- tracks ----------------------------------------------------------------------------

export async function findTrack(id: number, conn: Db = db()): Promise<TrackRow> {
  const row = Number.isInteger(id) ? await conn.selectFrom("tracks").selectAll().where("id", "=", id).executeTakeFirst() : undefined;
  if (!row) throw notFound();
  return row;
}

const STATUS_ORDER = sql<number>`CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'done' THEN 2 ELSE 3 END`;

/** With no status: active and paused. Otherwise one status, or "all". */
export async function listTracks(status: string | null, conn: Db = db()): Promise<TrackRow[]> {
  let query = conn.selectFrom("tracks").selectAll();
  if (status === null) query = query.where("status", "in", ["active", "paused"]);
  else if (status !== "all") query = query.where("status", "=", status);
  return query.orderBy(STATUS_ORDER).orderBy("id").execute();
}

export async function listGroups(conn: Db = db()): Promise<TrackGroupRow[]> {
  return conn.selectFrom("track_groups").selectAll().orderBy("position").orderBy("id").execute();
}

async function checkGroup(id: number | null | undefined, conn: Db): Promise<void> {
  if (id === null || id === undefined) return;
  if (!(await conn.selectFrom("track_groups").select("id").where("id", "=", id).executeTakeFirst())) throw invalid("That group does not exist.");
}

/** The earliest start a track may have, and the earliest day a range may ask for. */
export const EARLIEST_DAY = "2000-01-01";

/** A start day: a real day from 2000 on, and no more than a year ahead of today. */
function checkStart(startedOn: string, today: string): void {
  if (!isDate(startedOn)) throw invalid("Write the start day like 2026-11-30.");
  if (startedOn < EARLIEST_DAY) throw invalid("Start on 1 January 2000 or later.");
  if (startedOn > addDays(today, 366)) throw invalid("Start within a year from today.");
}

function checkShape(kind: TrackKind, fields: Parameters<typeof trackShapeProblems>[1]): void {
  const problem = trackShapeProblems(kind, fields)[0];
  if (problem) throw invalid(problem.message);
}

/** The longest a track's title may be, as the shared contract says. */
export const TITLE_MAX = 200;

function checkTitle(title: string): void {
  if (!title) throw invalid("Give it a title.");
  if (title.length > TITLE_MAX) throw invalid(`Keep the title to ${TITLE_MAX} characters.`);
}

export async function createTrack(
  values: CreateTrackRequest & { suggestion_id?: number | null; core_memory_id?: number | null },
  today: string,
  conn: Db = db(),
): Promise<TrackRow> {
  const title = values.title.trim();
  checkTitle(title);
  checkShape(values.kind, values);
  const startedOn = values.started_on ?? today;
  checkStart(startedOn, today);
  if (values.target_date && values.target_date < startedOn) throw invalid("The target date is before the start.");
  await checkGroup(values.group_id, conn);
  return conn
    .insertInto("tracks")
    .values({
      kind: values.kind,
      title,
      group_id: values.group_id ?? null,
      notes: values.notes?.trim() || null,
      started_on: startedOn,
      nudge_time: values.nudge_time ?? null,
      // A nudge whose time today has already passed is not sent today (see fireTrackNudges).
      nudge_set_at: values.nudge_time ? new Date() : null,
      cue: values.cue?.trim() || null,
      target_per_day: values.target_per_day ?? null,
      unit: values.unit?.trim() || null,
      days_of_week: values.days_of_week ? [...values.days_of_week].sort((a, b) => a - b) : null,
      times_per_week: values.times_per_week ?? null,
      target_date: values.target_date ?? null,
      target_value: values.target_value ?? null,
      suggestion_id: values.suggestion_id ?? null,
      core_memory_id: values.core_memory_id ?? null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/**
 * Only the fields sent change; null clears one. The result must still fit the
 * shape. The start may move, but not past a day already marked. Turning a daily
 * count on or off converts the marked days, so no history is lost:
 *   on   a day marked kept becomes one whose amount is the new target
 *   off  a day whose amount reached the old target becomes kept; any other
 *        amount stays as a partial, not kept
 * A changed target within count mode leaves the days as they are; they are
 * read against the new target.
 */
export async function updateTrack(id: number, changes: UpdateTrackRequest, today: string, conn: Db = db()): Promise<TrackRow> {
  return conn.transaction().execute((tx) => updateTrackIn(tx, id, changes, today));
}

async function updateTrackIn(conn: Db, id: number, changes: UpdateTrackRequest, today: string): Promise<TrackRow> {
  const found = await findTrack(id, conn);
  const row = (await conn.selectFrom("tracks").selectAll().where("id", "=", found.id).forUpdate().executeTakeFirst())!;
  const pick = <T>(change: T | undefined, current: T): T => (change === undefined ? current : change);

  const title = changes.title === undefined ? row.title : changes.title.trim();
  checkTitle(title);
  const shape = {
    cue: changes.cue === undefined ? row.cue : changes.cue?.trim() || null,
    target_per_day: pick(changes.target_per_day, num(row.target_per_day)),
    unit: changes.unit === undefined ? row.unit : changes.unit?.trim() || null,
    days_of_week: pick(changes.days_of_week, row.days_of_week),
    times_per_week: pick(changes.times_per_week, row.times_per_week),
    target_date: pick(changes.target_date, row.target_date),
    target_value: pick(changes.target_value, num(row.target_value)),
  };
  checkShape(row.kind as TrackKind, shape);
  const startedOn = changes.started_on ?? row.started_on;
  if (changes.started_on !== undefined && changes.started_on !== row.started_on) {
    checkStart(startedOn, today);
    const before = await conn.selectFrom("track_days").select("id").where("track_id", "=", row.id).where("day", "<", startedOn).executeTakeFirst();
    if (before) throw invalid("There are marked days before that start. Clear them first.");
  }
  if (shape.target_date && shape.target_date < startedOn) throw invalid("The target date is before the start.");
  if (changes.group_id !== undefined) await checkGroup(changes.group_id, conn);

  const oldTarget = num(row.target_per_day);
  const newTarget = shape.target_per_day;
  if (row.kind !== "goal" && oldTarget === null && newTarget !== null) {
    await conn.updateTable("track_days").set({ amount: newTarget, state: null, updated_at: new Date() }).where("track_id", "=", row.id).where("state", "=", "kept").execute();
  } else if (row.kind !== "goal" && oldTarget !== null && newTarget === null) {
    await conn
      .updateTable("track_days")
      .set({ state: "kept", amount: null, updated_at: new Date() })
      .where("track_id", "=", row.id)
      .where(sql<boolean>`amount >= ${oldTarget}`)
      .execute();
  }

  const status = changes.status ?? row.status;
  return conn
    .updateTable("tracks")
    .set({
      title,
      ...shape,
      started_on: startedOn,
      // A status the owner sets is theirs: an undone goal no longer has one to bring back.
      ...(changes.status !== undefined && changes.status !== row.status ? { status_before_undo: null } : {}),
      days_of_week: shape.days_of_week ? [...shape.days_of_week].sort((a, b) => a - b) : null,
      group_id: pick(changes.group_id, row.group_id),
      notes: changes.notes === undefined ? row.notes : changes.notes?.trim() || null,
      nudge_time: pick(changes.nudge_time, row.nudge_time),
      ...(changes.nudge_time !== undefined && changes.nudge_time !== row.nudge_time ? { nudge_set_at: changes.nudge_time ? new Date() : null } : {}),
      status,
      updated_at: new Date(),
    })
    .where("id", "=", row.id)
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function trackDetail(id: number, range: { from: string | null; to: string | null }, today: string, conn: Db = db()): Promise<TrackDetail> {
  const row = await findTrack(id, conn);
  const to = range.to ?? today;
  const from = range.from ?? addDays(to, -34);
  if (from < EARLIEST_DAY || to < EARLIEST_DAY) throw invalid("Ask for days from 1 January 2000 on.");
  if (from > to) throw invalid("The first day is after the last day.");
  if (daysBetween(from, to) > 366) throw invalid("Ask for a year of days at most.");

  const days = await conn.selectFrom("track_days").selectAll().where("track_id", "=", row.id).where("day", ">=", from).where("day", "<=", to).orderBy("day").execute();
  const steps =
    row.kind === "goal"
      ? await conn
          .selectFrom("tasks")
          .selectAll()
          .where("track_id", "=", row.id)
          .orderBy(sql`CASE status WHEN 'open' THEN 0 WHEN 'done' THEN 1 ELSE 2 END`)
          .orderBy("id")
          .execute()
      : [];
  const moments = await dayMoments(days, conn);
  return { track: await presentTrack(row, today, conn), days: days.map((day) => presentDay(row, day, moments)), steps: (await presentTasks(steps, conn)) as Task[] };
}

/**
 * Marks one day, or clears it. The day is today or earlier in the owner's time
 * zone, and not before the track started. What a mark may say depends on the
 * shape (see markTrackDayRequest in the shared contract).
 */
export async function markDay(id: number, day: string, body: MarkTrackDayRequest, today: string, conn: Db = db()): Promise<TrackDay | null> {
  return inTransaction(conn, (tx) => markDayIn(tx, id, day, body, today));
}

async function markDayIn(conn: Db, id: number, day: string, body: MarkTrackDayRequest, today: string): Promise<TrackDay | null> {
  // The track is locked, as a day not marked yet has no row to lock: two marks of one day take turns.
  const found = await findTrack(id, conn);
  const track = await conn.selectFrom("tracks").selectAll().where("id", "=", found.id).forNoKeyUpdate().executeTakeFirstOrThrow();
  if (!isDate(day)) throw invalid("Write the day like 2026-11-30.");
  if (day > today) throw invalid("That day has not come yet.");
  if (day < track.started_on) throw invalid("That day is before the track started.");

  const kind = track.kind as TrackKind;
  const target = num(track.target_per_day);
  const counted = kind !== "goal" && target !== null;
  const sentState = body.state;
  const sentAmount = body.amount;

  if (kind === "goal") {
    if (sentState) throw invalid("A goal's day takes an amount, not kept or slipped.");
  } else if (kind === "avoid") {
    if (sentState === "kept") throw invalid("Every day you avoid it is kept already. Mark a slip, or clear it.");
    if (sentAmount !== undefined && sentAmount !== null) throw invalid("This track does not count amounts.");
  } else {
    if (sentState === "slipped") throw invalid("Mark the day kept, or clear it.");
    if (target === null && sentAmount !== undefined && sentAmount !== null) throw invalid("This track does not count amounts. Give it a daily count first.");
  }

  // What is not sent stays as it was: a note alone never touches the mark.
  // An explicit state null clears the mark (on a counted track or a goal, the amount too, unless one is sent).
  const existing = await conn.selectFrom("track_days").selectAll().where("track_id", "=", track.id).where("day", "=", day).executeTakeFirst();
  let state: string | null = sentState !== undefined ? sentState : (existing?.state ?? null);
  let amount: number | null = sentAmount !== undefined ? sentAmount : sentState === null && (counted || kind === "goal") ? null : num(existing?.amount ?? null);
  if (counted) {
    // "Kept" on a counted track records the full target; the amount decides, so no state is stored.
    if (sentState === "kept" && sentAmount === undefined) amount = target;
    state = null;
  }
  if (kind === "goal") state = null;
  const note = body.note !== undefined ? body.note?.trim() || null : (existing?.note ?? null);

  if (state === null && amount === null && existing?.source === "entry") await rememberUndone("track", track.id, existing.moment_id, day, conn);
  if (state === null && amount === null && note === null) {
    await conn.deleteFrom("track_days").where("track_id", "=", track.id).where("day", "=", day).execute();
    return null;
  }

  const row = await conn
    .insertInto("track_days")
    .values({ track_id: track.id, day, state, amount, note, source: "you", moment_id: null })
    .onConflict((conflict) => conflict.columns(["track_id", "day"]).doUpdateSet({ state, amount, note, source: "you", moment_id: null, updated_at: new Date() }))
    .returningAll()
    .executeTakeFirstOrThrow();
  return presentDay(track, row);
}

/** A step of a goal: an ordinary task on the track. */
export async function createStep(id: number, values: CreateTrackStepRequest, conn: Db = db()): Promise<TaskRow> {
  const track = await findTrack(id, conn);
  if (track.kind !== "goal") throw invalid("Only a goal has steps.");
  return createTask({ title: values.title, due_on: values.due_on, track_id: track.id }, conn);
}

// --- groups ------------------------------------------------------------------------------

export async function findGroup(id: number, conn: Db = db()): Promise<TrackGroupRow> {
  const row = Number.isInteger(id) ? await conn.selectFrom("track_groups").selectAll().where("id", "=", id).executeTakeFirst() : undefined;
  if (!row) throw notFound();
  return row;
}

/** A new group goes last unless a position is given. */
export async function createGroup(values: CreateTrackGroupRequest, conn: Db = db()): Promise<TrackGroupRow> {
  const name = values.name.trim();
  if (!name) throw invalid("Give it a name.");
  let position = values.position;
  if (position === undefined) {
    const last = await conn.selectFrom("track_groups").select((eb) => eb.fn.max("position").as("position")).executeTakeFirst();
    position = last?.position === null || last?.position === undefined ? 0 : Number(last.position) + 1;
  }
  return conn.insertInto("track_groups").values({ name, position }).returningAll().executeTakeFirstOrThrow();
}

export async function updateGroup(id: number, changes: UpdateTrackGroupRequest, conn: Db = db()): Promise<TrackGroupRow> {
  const row = await findGroup(id, conn);
  const name = changes.name === undefined ? row.name : changes.name.trim();
  if (!name) throw invalid("Give it a name.");
  return conn
    .updateTable("track_groups")
    .set({ name, position: changes.position ?? row.position, updated_at: new Date() })
    .where("id", "=", row.id)
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** A group is only a label: deleting it ungroups its tracks, which stay as they are. */
export async function deleteGroup(id: number, conn: Db = db()): Promise<void> {
  await conn.transaction().execute(async (tx) => {
    const row = await findGroup(id, tx);
    await tx.updateTable("tracks").set({ group_id: null, updated_at: new Date() }).where("group_id", "=", row.id).execute();
    await tx.deleteFrom("track_groups").where("id", "=", row.id).execute();
  });
}

// --- goals accepted in the inbox ----------------------------------------------------------

/**
 * The goal track an accepted goal makes, started on the entry's day (or today).
 * Undone and accepted again, the same track comes back, as the core memory does.
 */
export async function acceptGoalTrack(
  tx: Db,
  goal: { id: number; entry_id: number | null },
  values: { title: string; core_memory_id: number; today: string },
): Promise<TrackRow> {
  const earlier = await restoreSuggestionTrack(tx, goal.id, { core_memory_id: values.core_memory_id });
  if (earlier) return earlier;
  const entryDay = goal.entry_id !== null ? (await tx.selectFrom("entries").select("occurred_on").where("id", "=", goal.entry_id).executeTakeFirst())?.occurred_on : undefined;
  // An entry dated outside what a start may be (before 2000) starts the track today instead.
  const startedOn = entryDay && entryDay >= EARLIEST_DAY && entryDay <= values.today ? entryDay : values.today;
  return createTrack({ kind: "goal", title: values.title, started_on: startedOn, suggestion_id: goal.id, core_memory_id: values.core_memory_id }, values.today, tx);
}

/** The track a suggestion made before, locked, to bring back as it was when it is accepted again. */
async function restoreSuggestionTrack(tx: Db, suggestionId: number, changes: Partial<Pick<TrackRow, "core_memory_id">> = {}): Promise<TrackRow | null> {
  const earlier = await tx.selectFrom("tracks").selectAll().where("suggestion_id", "=", suggestionId).forUpdate().executeTakeFirst();
  if (!earlier) return null;
  // Back to the status it had when the undo archived it. One the owner had
  // archived themselves before the undo stays archived.
  const status = earlier.status === "archived" && earlier.status_before_undo ? earlier.status_before_undo : earlier.status;
  return tx
    .updateTable("tracks")
    .set({ status, status_before_undo: null, ...changes, updated_at: new Date() })
    .where("id", "=", earlier.id)
    .returningAll()
    .executeTakeFirstOrThrow();
}

/**
 * The track an accepted track offer makes, made exactly as POST /api/tracks
 * makes one (createTrack: the same shape rules, start and group checks), from
 * the proposal with your changes over it. Undone and accepted again, the same
 * track comes back as it was, as a goal's does.
 */
export async function acceptTrackOffer(
  tx: Db,
  offer: { id: number; title: string; proposal: SuggestionProposal },
  final: SuggestionProposal & { title: string },
  changes: SuggestionProposal,
  today: string,
): Promise<{ track: TrackRow; decision: Record<string, unknown> | null }> {
  const earlier = await tx.selectFrom("tracks").selectAll().where("suggestion_id", "=", offer.id).forUpdate().executeTakeFirst();
  if (earlier) {
    // The shape is set when a track is made: a different one is refused, the track's own sent back is no change.
    const days = (value: number[] | null | undefined) => JSON.stringify(value ? [...value].sort((a, b) => a - b) : null);
    const reshaped =
      (changes.track_kind !== undefined && changes.track_kind !== earlier.kind) ||
      (changes.days_of_week !== undefined && days(changes.days_of_week) !== days(earlier.days_of_week)) ||
      (changes.times_per_week !== undefined && (changes.times_per_week ?? null) !== earlier.times_per_week);
    if (reshaped) throw invalid("A track's shape is set when it is made. Change it on the track's page, or make a new track.");
    await restoreSuggestionTrack(tx, offer.id);
    // A new title, group or nudge is applied as PATCH /api/tracks/:id applies it.
    const update: UpdateTrackRequest = {};
    if (changes.title !== undefined && changes.title.trim() !== earlier.title) update.title = changes.title;
    if (changes.group_id !== undefined && changes.group_id !== earlier.group_id) update.group_id = changes.group_id;
    if (changes.nudge_time !== undefined && changes.nudge_time !== earlier.nudge_time) update.nudge_time = changes.nudge_time;
    const track = await updateTrackIn(tx, earlier.id, update, today);
    return { track, decision: standingDecision(offer, track) };
  }
  const kind = final.track_kind;
  if (!kind || !(TRACK_OFFER_KINDS as readonly string[]).includes(kind)) throw invalid("Choose every day, certain days or stop doing.");
  const track = await createTrack(
    {
      kind,
      title: final.title,
      days_of_week: final.days_of_week ?? null,
      times_per_week: final.times_per_week ?? null,
      nudge_time: final.nudge_time ?? null,
      group_id: final.group_id ?? null,
      started_on: final.started_on ?? today,
      suggestion_id: offer.id,
    },
    today,
    tx,
  );
  return { track, decision: null };
}

/** How a track differs from the offer it came from, field by field, as the offer names them. */
function standingDecision(offer: { title: string; proposal: SuggestionProposal }, track: TrackRow): Record<string, unknown> {
  const proposed: Record<string, unknown> = { title: offer.title, ...offer.proposal };
  const stands: Record<string, unknown> = {
    title: track.title,
    track_kind: track.kind,
    days_of_week: track.days_of_week,
    times_per_week: track.times_per_week,
    group_id: track.group_id,
    nudge_time: track.nudge_time,
  };
  const differing: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(stands)) if (JSON.stringify(value ?? null) !== JSON.stringify(proposed[key] ?? null)) differing[key] = value;
  return differing;
}

/**
 * Undoing a goal or a track offer puts its track aside: archived, never
 * deleted, remembering the status it had so accepting again restores it.
 * Steps the owner added to a goal stay as they are, open and on the track:
 * they are the owner's tasks. Marked days stay too.
 */
export async function archiveGoalTrack(tx: Db, suggestionId: number, now: Date): Promise<void> {
  await tx
    .updateTable("tracks")
    .set((eb) => ({ status_before_undo: eb.ref("status"), status: "archived", updated_at: now }))
    .where("suggestion_id", "=", suggestionId)
    .where("status", "<>", "archived")
    .execute();
}

/** Today in the owner's zone. */
export const todayIn = (zone: string, now = new Date()): string => localDate(now, zone);

// --- marked by an entry ------------------------------------------------------------------

/**
 * Why an entry may not mark this day of this track, or null when it may. An
 * entry marks only an active daily, weekly or avoid track (never a goal: its
 * steps are tasks), and only a day from the track's start to today. The age
 * rules of the pass that asks (the rulebook's) come on top.
 */
export function entryMarkProblem(track: Pick<TrackRow, "kind" | "status" | "started_on">, day: string, today: string): string | null {
  if (track.kind === "goal") return "a goal is never marked by an entry";
  if (track.status !== "active") return "the track is not active";
  if (!isDate(day)) return "no day";
  if (day < track.started_on) return "before the track started";
  if (day > today) return "a day still to come";
  return null;
}

/**
 * Marks a day because an entry said so (a certain match, or a done check you
 * confirmed): kept (with the amount said, on a counted track), or slipped on
 * an avoid track. Never over a day already marked, by you or by an entry: the
 * existing mark stands and null is returned. An avoid day said to be kept is
 * kept already, so nothing is written for it (null). The row points at the
 * passage (source "entry"), so it can be shown and undone.
 */
export async function markDayFromEntry(
  track: TrackRow,
  day: string,
  said: { state: DayState | null; amount: number | null },
  momentId: number,
  today: string,
  conn: Db = db(),
): Promise<TrackDayRow | null> {
  if (entryMarkProblem(track, day, today)) return null;
  const counted = track.kind !== "avoid" && num(track.target_per_day) !== null;
  let state: DayState | null;
  let amount: number | null = null;
  if (track.kind === "avoid") {
    if (said.state !== "slipped") return null;
    state = "slipped";
  } else if (counted) {
    if (said.amount === null || !(said.amount > 0)) return null;
    state = null;
    amount = said.amount;
  } else {
    state = "kept";
  }
  return (
    (await conn
      .insertInto("track_days")
      .values({ track_id: track.id, day, state, amount, note: null, source: "entry", moment_id: momentId })
      .onConflict((conflict) => conflict.columns(["track_id", "day"]).doNothing())
      .returningAll()
      .executeTakeFirst()) ?? null
  );
}

/**
 * Takes back a day an entry marked: the row goes (it never replaced anything).
 * Only while it is still the entry's mark from one of these passages; once you
 * marked the day yourself it is yours, and false is returned.
 */
export async function unmarkDayFromEntry(rowId: number, momentIds: number[], conn: Db = db()): Promise<boolean> {
  if (momentIds.length === 0) return false;
  const gone = await conn.deleteFrom("track_days").where("id", "=", rowId).where("source", "=", "entry").where("moment_id", "in", momentIds).returning("id").execute();
  return gone.length > 0;
}
