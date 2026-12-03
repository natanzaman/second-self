import {
  trackShapeProblems,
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
import { createTask, presentTasks } from "./actions";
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

function presentDay(track: TrackRow, row: TrackDayRow): TrackDay {
  const amount = num(row.amount);
  const target = num(track.target_per_day);
  // With a daily count the amount decides, so a changed target is read the same everywhere.
  const state = track.kind !== "goal" && target !== null ? ((amount ?? 0) >= target ? "kept" : null) : (row.state as DayState | null);
  return { day: row.day, state, amount, note: row.note, source: row.source as DaySource, moment_id: row.moment_id };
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

function checkShape(kind: TrackKind, fields: Parameters<typeof trackShapeProblems>[1]): void {
  const problem = trackShapeProblems(kind, fields)[0];
  if (problem) throw invalid(problem.message);
}

export async function createTrack(
  values: CreateTrackRequest & { suggestion_id?: number | null; core_memory_id?: number | null },
  today: string,
  conn: Db = db(),
): Promise<TrackRow> {
  const title = values.title.trim();
  if (!title) throw invalid("Give it a title.");
  checkShape(values.kind, values);
  const startedOn = values.started_on ?? today;
  if (!isDate(startedOn)) throw invalid("The start day is not a real date.");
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

/** Only the fields sent change; null clears one. The result must still fit the shape. */
export async function updateTrack(id: number, changes: UpdateTrackRequest, conn: Db = db()): Promise<TrackRow> {
  const row = await findTrack(id, conn);
  const pick = <T>(change: T | undefined, current: T): T => (change === undefined ? current : change);

  const title = changes.title === undefined ? row.title : changes.title.trim();
  if (!title) throw invalid("Give it a title.");
  const shape = {
    target_per_day: pick(changes.target_per_day, num(row.target_per_day)),
    unit: changes.unit === undefined ? row.unit : changes.unit?.trim() || null,
    days_of_week: pick(changes.days_of_week, row.days_of_week),
    times_per_week: pick(changes.times_per_week, row.times_per_week),
    target_date: pick(changes.target_date, row.target_date),
    target_value: pick(changes.target_value, num(row.target_value)),
  };
  checkShape(row.kind as TrackKind, shape);
  if (shape.target_date && shape.target_date < row.started_on) throw invalid("The target date is before the start.");
  if (changes.group_id !== undefined) await checkGroup(changes.group_id, conn);

  return conn
    .updateTable("tracks")
    .set({
      title,
      ...shape,
      days_of_week: shape.days_of_week ? [...shape.days_of_week].sort((a, b) => a - b) : null,
      group_id: pick(changes.group_id, row.group_id),
      notes: changes.notes === undefined ? row.notes : changes.notes?.trim() || null,
      nudge_time: pick(changes.nudge_time, row.nudge_time),
      status: changes.status ?? row.status,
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
  return { track: await presentTrack(row, today, conn), days: days.map((day) => presentDay(row, day)), steps: (await presentTasks(steps, conn)) as Task[] };
}

/**
 * Marks one day, or clears it. The day is today or earlier in the owner's time
 * zone, and not before the track started. What a mark may say depends on the
 * shape (see markTrackDayRequest in the shared contract).
 */
export async function markDay(id: number, day: string, body: MarkTrackDayRequest, today: string, conn: Db = db()): Promise<TrackDay | null> {
  const track = await findTrack(id, conn);
  if (!isDate(day)) throw invalid("Write the day like 2026-11-30.");
  if (day > today) throw invalid("That day has not come yet.");
  if (day < track.started_on) throw invalid("That day is before the track started.");

  const kind = track.kind as TrackKind;
  const target = num(track.target_per_day);
  const state = body.state ?? null;
  let amount = body.amount ?? null;

  if (kind === "goal") {
    if (state !== null) throw invalid("A goal's day takes an amount, not kept or slipped.");
  } else if (kind === "avoid") {
    if (state === "kept") throw invalid("Every day you avoid it is kept already. Mark a slip, or clear it.");
    if (amount !== null) throw invalid("This track does not count amounts.");
  } else {
    if (state === "slipped") throw invalid("Mark the day kept, or clear it.");
    if (target === null && amount !== null) throw invalid("This track does not count amounts. Give it a daily count first.");
    // "Kept" on a counted track records the full target.
    if (target !== null && state === "kept" && amount === null) amount = target;
  }

  if (state === null && amount === null) {
    await conn.deleteFrom("track_days").where("track_id", "=", track.id).where("day", "=", day).execute();
    return null;
  }

  // On a counted track the amount decides whether the day is kept, so no state is stored.
  const stored = kind !== "goal" && target !== null ? null : state;
  const note = body.note === undefined ? undefined : body.note?.trim() || null;
  const row = await conn
    .insertInto("track_days")
    .values({ track_id: track.id, day, state: stored, amount, note: note ?? null, source: "you", moment_id: null })
    .onConflict((conflict) =>
      conflict.columns(["track_id", "day"]).doUpdateSet({ state: stored, amount, ...(note !== undefined ? { note } : {}), source: "you", updated_at: new Date() }),
    )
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
  const earlier = await tx.selectFrom("tracks").selectAll().where("suggestion_id", "=", goal.id).forUpdate().executeTakeFirst();
  if (earlier) {
    return tx
      .updateTable("tracks")
      .set({ status: "active", core_memory_id: values.core_memory_id, updated_at: new Date() })
      .where("id", "=", earlier.id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }
  const entryDay = goal.entry_id !== null ? (await tx.selectFrom("entries").select("occurred_on").where("id", "=", goal.entry_id).executeTakeFirst())?.occurred_on : undefined;
  return createTrack({ kind: "goal", title: values.title, started_on: entryDay ?? values.today, suggestion_id: goal.id, core_memory_id: values.core_memory_id }, values.today, tx);
}

/** Undoing the goal puts its track aside: archived, never deleted. */
export async function archiveGoalTrack(tx: Db, suggestionId: number, now: Date): Promise<void> {
  await tx.updateTable("tracks").set({ status: "archived", updated_at: now }).where("suggestion_id", "=", suggestionId).where("status", "<>", "archived").execute();
}

/** Today in the owner's zone. */
export const todayIn = (zone: string, now = new Date()): string => localDate(now, zone);
