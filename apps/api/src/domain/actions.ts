import type {
  CreateEventRequest,
  CreateReminderRequest,
  CreateTaskRequest,
  DoneSource,
  PartOfDay,
  Reminder,
  ReminderStatus,
  ScheduleItem,
  ScheduleStatus,
  Task,
  TaskStatus,
  UpdateEventRequest,
  UpdateReminderRequest,
  UpdateTaskRequest,
} from "@second-self/shared";
import { db, type Db } from "../db";
import type { EventRow, ReminderRow, TaskRow } from "../db/schema";
import { HttpError, invalid, notFound } from "../errors";
import { isDate } from "./time";

// Tasks, the schedule and reminders: the things you accepted or made yourself.
//
// Nothing here is deleted. A task is dropped, a schedule item is skipped, a
// reminder is cancelled, and each keeps the suggestion it came from.

/** Runs `work` in the caller's transaction, or in one of its own. */
export const inTransaction = <T>(conn: Db, work: (tx: Db) => Promise<T>): Promise<T> => (conn.isTransaction ? work(conn) : conn.transaction().execute(work));

const conflict = (message: string) => new HttpError(409, "conflict", message);

// --- shared context: the words that triggered a thing, and where it was said done ---

interface Context {
  quotes: Map<number, string | null>;
  moments: Map<number, { moment_id: number; entry_id: number; quote: string }>;
}

async function context(rows: { suggestion_id: number | null; done_moment_id?: number | null }[], conn: Db): Promise<Context> {
  const suggestionIds = [...new Set(rows.map((row) => row.suggestion_id).filter((id): id is number => id !== null))];
  const momentIds = [...new Set(rows.map((row) => row.done_moment_id).filter((id): id is number => id !== null && id !== undefined))];
  const suggestions = suggestionIds.length ? await conn.selectFrom("suggestions").select(["id", "quote"]).where("id", "in", suggestionIds).execute() : [];
  const moments = momentIds.length ? await conn.selectFrom("moments").select(["id", "entry_id", "text"]).where("id", "in", momentIds).execute() : [];
  return {
    quotes: new Map(suggestions.map((row) => [row.id, row.quote])),
    moments: new Map(moments.map((row) => [row.id, { moment_id: row.id, entry_id: row.entry_id, quote: row.text }])),
  };
}

// --- tasks -------------------------------------------------------------------------

export async function presentTasks(rows: TaskRow[], conn: Db = db()): Promise<Task[]> {
  const found = await context(rows, conn);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    notes: row.notes,
    due_on: row.due_on,
    status: row.status as TaskStatus,
    done_at: row.done_at ? row.done_at.toISOString() : null,
    done_source: row.done_source as DoneSource | null,
    done_moment: row.done_moment_id !== null ? (found.moments.get(row.done_moment_id) ?? null) : null,
    suggestion_id: row.suggestion_id,
    quote: row.suggestion_id !== null ? (found.quotes.get(row.suggestion_id) ?? null) : null,
    track_id: row.track_id,
    created_at: row.created_at.toISOString(),
  }));
}

export const presentTask = async (row: TaskRow, conn: Db = db()): Promise<Task> => (await presentTasks([row], conn))[0]!;

export async function findTask(id: number, conn: Db = db(), lock = false): Promise<TaskRow> {
  const query = conn.selectFrom("tasks").selectAll().where("id", "=", id);
  const row = Number.isInteger(id) ? await (lock ? query.forUpdate() : query).executeTakeFirst() : undefined;
  if (!row) throw notFound();
  return row;
}

/** Open: due first, then newest. Done: most recently done first. */
export async function listTasks(status: string, conn: Db = db()): Promise<TaskRow[]> {
  let query = conn.selectFrom("tasks").selectAll();
  if (status !== "all") query = query.where("status", "=", status);
  if (status === "done") return query.orderBy("done_at", "desc").orderBy("id", "desc").execute();
  return query.orderBy((eb) => eb.fn.coalesce("due_on", eb.val("9999-12-31")), "asc").orderBy("id", "desc").execute();
}

/** A task's track is a goal: only a goal has steps. */
async function checkGoalTrack(id: number | null | undefined, conn: Db): Promise<void> {
  if (id === null || id === undefined) return;
  const track = await conn.selectFrom("tracks").select("kind").where("id", "=", id).executeTakeFirst();
  if (!track || track.kind !== "goal") throw invalid("That goal does not exist.");
}

function checkDate(value: string | null | undefined, what: string): void {
  if (value !== null && value !== undefined && !isDate(value)) throw invalid(`${what} is not a real date.`);
}

export async function createTask(
  values: CreateTaskRequest & { suggestion_id?: number | null; core_memory_id?: number | null },
  conn: Db = db(),
): Promise<TaskRow> {
  const title = values.title.trim();
  if (!title) throw invalid("Give the task a title.");
  checkDate(values.due_on, "The due date");
  await checkGoalTrack(values.track_id, conn);
  return conn
    .insertInto("tasks")
    .values({
      title,
      notes: values.notes?.trim() || null,
      due_on: values.due_on ?? null,
      suggestion_id: values.suggestion_id ?? null,
      core_memory_id: values.core_memory_id ?? null,
      track_id: values.track_id ?? null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/**
 * Marking a task done by hand records that you did it. Reopening it clears
 * everything about how it was done, including a match the journal made: that
 * is how a wrong evening match is undone.
 */
export async function updateTask(id: number, changes: UpdateTaskRequest, conn: Db = db()): Promise<TaskRow> {
  return inTransaction(conn, (tx) => updateTaskIn(tx, id, changes));
}

async function updateTaskIn(conn: Db, id: number, changes: UpdateTaskRequest): Promise<TaskRow> {
  // Locked, because every field is written back: an edit made meanwhile is waited for, then kept.
  const row = await findTask(id, conn, true);
  const title = changes.title === undefined ? row.title : changes.title.trim();
  if (!title) throw invalid("Give the task a title.");
  checkDate(changes.due_on, "The due date");
  if (changes.track_id !== undefined) await checkGoalTrack(changes.track_id, conn);

  const done =
    changes.status === undefined || changes.status === row.status
      ? {}
      : changes.status === "done"
        ? { done_at: new Date(), done_source: "you", done_moment_id: null }
        : changes.status === "open"
          ? { done_at: null, done_source: null, done_moment_id: null }
          : {};

  const updated = await conn
    .updateTable("tasks")
    .set({
      title,
      notes: changes.notes === undefined ? row.notes : changes.notes?.trim() || null,
      due_on: changes.due_on === undefined ? row.due_on : changes.due_on,
      status: changes.status ?? row.status,
      track_id: changes.track_id === undefined ? row.track_id : changes.track_id,
      ...done,
      updated_at: new Date(),
    })
    .where("id", "=", row.id)
    .returningAll()
    .executeTakeFirstOrThrow();

  if (changes.status === "open" && row.done_source === "journal") await rememberUndone("task", row.id, row.done_moment_id, null, conn);
  // A reminder about something finished or let go has nothing left to say.
  if (changes.status === "done" || changes.status === "dropped") await settleReminders({ task_id: row.id }, changes.status === "done" ? "acknowledged" : "cancelled", conn);
  return updated;
}

// --- the schedule ------------------------------------------------------------------

const PART_START: Record<string, string> = { morning: "08:00", afternoon: "13:00", evening: "19:00" };

/** Day order, then time; an item with only a part of the day sits where that part begins. */
export function scheduleOrder(a: EventRow, b: EventRow): number {
  const key = (row: EventRow) => `${row.date} ${row.start_time ?? PART_START[row.part_of_day ?? ""] ?? "99:99"} ${String(row.id).padStart(12, "0")}`;
  return key(a).localeCompare(key(b));
}

export async function presentEvents(rows: EventRow[], conn: Db = db()): Promise<ScheduleItem[]> {
  const found = await context(rows, conn);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    date: row.date,
    start_time: row.start_time,
    end_time: row.end_time,
    part_of_day: row.part_of_day as PartOfDay | null,
    status: row.status as ScheduleStatus,
    done_source: row.done_source as DoneSource | null,
    done_moment: row.done_moment_id !== null ? (found.moments.get(row.done_moment_id) ?? null) : null,
    suggestion_id: row.suggestion_id,
    quote: row.suggestion_id !== null ? (found.quotes.get(row.suggestion_id) ?? null) : null,
    created_at: row.created_at.toISOString(),
  }));
}

export const presentEvent = async (row: EventRow, conn: Db = db()): Promise<ScheduleItem> => (await presentEvents([row], conn))[0]!;

export async function findEvent(id: number, conn: Db = db(), lock = false): Promise<EventRow> {
  const query = conn.selectFrom("events").selectAll().where("id", "=", id);
  const row = Number.isInteger(id) ? await (lock ? query.forUpdate() : query).executeTakeFirst() : undefined;
  if (!row) throw notFound();
  return row;
}

export async function listEvents(range: { from?: string | null; to?: string | null }, conn: Db = db()): Promise<EventRow[]> {
  let query = conn.selectFrom("events").selectAll();
  if (range.from) query = query.where("date", ">=", range.from);
  if (range.to) query = query.where("date", "<=", range.to);
  return (await query.execute()).sort(scheduleOrder);
}

function checkTimes(start: string | null, end: string | null): void {
  if (start && end && end <= start) throw invalid("The end time is not after the start time.");
  if (!start && end) throw invalid("Give a start time as well as an end time.");
}

export async function createEvent(values: CreateEventRequest & { suggestion_id?: number | null; core_memory_id?: number | null }, conn: Db = db()): Promise<EventRow> {
  const title = values.title.trim();
  if (!title) throw invalid("Give it a title.");
  if (!isDate(values.date)) throw invalid("Pick a real day for it.");
  checkTimes(values.start_time ?? null, values.end_time ?? null);
  return conn
    .insertInto("events")
    .values({
      title,
      date: values.date,
      start_time: values.start_time ?? null,
      end_time: values.end_time ?? null,
      // A part of the day only stands in for a time that was not given.
      part_of_day: values.start_time ? null : (values.part_of_day ?? null),
      suggestion_id: values.suggestion_id ?? null,
      core_memory_id: values.core_memory_id ?? null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function updateEvent(id: number, changes: UpdateEventRequest, conn: Db = db()): Promise<EventRow> {
  return inTransaction(conn, (tx) => updateEventIn(tx, id, changes));
}

async function updateEventIn(conn: Db, id: number, changes: UpdateEventRequest): Promise<EventRow> {
  // Locked, because every field is written back: an edit made meanwhile is waited for, then kept.
  const row = await findEvent(id, conn, true);
  const title = changes.title === undefined ? row.title : changes.title.trim();
  if (!title) throw invalid("Give it a title.");
  const date = changes.date ?? row.date;
  if (!isDate(date)) throw invalid("Pick a real day for it.");
  const start = changes.start_time === undefined ? row.start_time : changes.start_time;
  const end = changes.end_time === undefined ? row.end_time : changes.end_time;
  checkTimes(start, end);

  const done =
    changes.status === undefined || changes.status === row.status
      ? {}
      : changes.status === "done"
        ? { done_source: "you", done_moment_id: null }
        : changes.status === "planned"
          ? { done_source: null, done_moment_id: null }
          : {};
  // Moved to another day by hand while closed by an entry: it is yours now, and no re-reading reopens it.
  if (changes.status === undefined && date !== row.date && row.done_source === "journal") Object.assign(done, { done_source: "you", done_moment_id: null });

  const updated = await conn
    .updateTable("events")
    .set({
      title,
      date,
      start_time: start,
      end_time: end,
      part_of_day: start ? null : changes.part_of_day === undefined ? row.part_of_day : changes.part_of_day,
      status: changes.status ?? row.status,
      ...done,
      updated_at: new Date(),
    })
    .where("id", "=", row.id)
    .returningAll()
    .executeTakeFirstOrThrow();

  if (changes.status === "planned" && row.done_source === "journal") await rememberUndone("event", row.id, row.done_moment_id, null, conn);
  if (changes.status === "done" || changes.status === "skipped") await settleReminders({ event_id: row.id }, changes.status === "done" ? "acknowledged" : "cancelled", conn);
  return updated;
}

// --- reminders ---------------------------------------------------------------------

export async function presentReminders(rows: ReminderRow[], conn: Db = db()): Promise<Reminder[]> {
  const found = await context(rows, conn);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    remind_at: row.remind_at.toISOString(),
    status: row.status as ReminderStatus,
    sent_count: row.sent_count,
    task_id: row.task_id,
    event_id: row.event_id,
    suggestion_id: row.suggestion_id,
    quote: row.suggestion_id !== null ? (found.quotes.get(row.suggestion_id) ?? null) : null,
    created_at: row.created_at.toISOString(),
  }));
}

export const presentReminder = async (row: ReminderRow, conn: Db = db()): Promise<Reminder> => (await presentReminders([row], conn))[0]!;

export async function findReminder(id: number, conn: Db = db()): Promise<ReminderRow> {
  const row = Number.isInteger(id) ? await conn.selectFrom("reminders").selectAll().where("id", "=", id).executeTakeFirst() : undefined;
  if (!row) throw notFound();
  return row;
}

/** Soonest first. With no status: the ones still ahead of you or waiting for an answer. */
export async function listReminders(status: string | null, conn: Db = db()): Promise<ReminderRow[]> {
  let query = conn.selectFrom("reminders").selectAll();
  if (status === null) query = query.where("status", "in", ["scheduled", "sent"]);
  else if (status !== "all") query = query.where("status", "=", status);
  return query.orderBy("remind_at").orderBy("id").execute();
}

function futureInstant(value: string, now: Date): Date {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) throw invalid("Give the reminder a date and time.");
  if (instant.getTime() <= now.getTime()) throw invalid("That time has already passed. Pick a later one.");
  return instant;
}

export async function createReminder(
  values: CreateReminderRequest & { suggestion_id?: number | null; core_memory_id?: number | null },
  conn: Db = db(),
  now = new Date(),
): Promise<ReminderRow> {
  const title = values.title.trim();
  if (!title) throw invalid("Give the reminder a title.");
  const remindAt = futureInstant(values.remind_at, now);
  if (values.task_id !== undefined && !(await conn.selectFrom("tasks").select("id").where("id", "=", values.task_id).executeTakeFirst())) throw invalid("That task does not exist.");
  if (values.event_id !== undefined && !(await conn.selectFrom("events").select("id").where("id", "=", values.event_id).executeTakeFirst())) throw invalid("That schedule item does not exist.");

  return conn
    .insertInto("reminders")
    .values({
      title,
      remind_at: remindAt,
      task_id: values.task_id ?? null,
      event_id: values.event_id ?? null,
      suggestion_id: values.suggestion_id ?? null,
      core_memory_id: values.core_memory_id ?? null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** A new time starts the reminder afresh; cancelling stops it; scheduling a cancelled one brings it back. */
export async function updateReminder(id: number, changes: UpdateReminderRequest, conn: Db = db(), now = new Date()): Promise<ReminderRow> {
  const row = await findReminder(id, conn);
  const title = changes.title === undefined ? row.title : changes.title.trim();
  if (!title) throw invalid("Give the reminder a title.");

  let set: Record<string, unknown> = { title, updated_at: new Date() };
  if (changes.status === "cancelled") {
    set = { ...set, status: "cancelled", next_nudge_at: null };
  } else if (changes.remind_at !== undefined || changes.status === "scheduled") {
    const remindAt = futureInstant(changes.remind_at ?? row.remind_at.toISOString(), now);
    set = { ...set, remind_at: remindAt, status: "scheduled", sent_count: 0, last_sent_at: null, next_nudge_at: null, acknowledged_at: null };
  }
  return conn.updateTable("reminders").set(set).where("id", "=", row.id).returningAll().executeTakeFirstOrThrow();
}

/** "Got it": the nudging stops. */
export async function acknowledgeReminder(id: number, conn: Db = db()): Promise<ReminderRow> {
  const row = await findReminder(id, conn);
  if (row.status === "acknowledged") return row;
  if (row.status !== "sent") throw conflict(row.status === "scheduled" ? "This reminder has not gone off yet. Cancel it if you no longer want it." : "This reminder is already closed.");
  return conn
    .updateTable("reminders")
    .set({ status: "acknowledged", acknowledged_at: new Date(), next_nudge_at: null, updated_at: new Date() })
    .where("id", "=", row.id)
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** Records that you took back what an entry did by itself, so reading that entry again does not do it again. */
export async function rememberUndone(target: "task" | "event" | "track", targetId: number, momentId: number | null, day: string | null, conn: Db): Promise<void> {
  if (momentId === null) return;
  const moment = await conn.selectFrom("moments").select("entry_id").where("id", "=", momentId).executeTakeFirst();
  if (!moment) return;
  await conn.insertInto("undone_matches").values({ entry_id: moment.entry_id, target, target_id: targetId, day }).onConflict((conflict) => conflict.doNothing()).execute();
}

/** Closes the live reminders about a task or schedule item that is finished or let go. */
export async function settleReminders(about: { task_id?: number; event_id?: number }, status: "acknowledged" | "cancelled", conn: Db = db(), from: ("scheduled" | "sent")[] = ["scheduled", "sent"]): Promise<void> {
  let query = conn
    .updateTable("reminders")
    .set({ status, next_nudge_at: null, acknowledged_at: status === "acknowledged" ? new Date() : null, updated_at: new Date() })
    .where("status", "in", from);
  if (about.task_id !== undefined) query = query.where("task_id", "=", about.task_id);
  else if (about.event_id !== undefined) query = query.where("event_id", "=", about.event_id);
  else return;
  await query.execute();
}

// --- closed by an entry ------------------------------------------------------------

/**
 * Marks an open task or a planned schedule item done because an entry said so
 * (the evening match, or a done check you confirmed), pointing at the passage.
 * Only from open or planned: anything else is left as it is, and false is returned.
 */
export async function closeFromJournal(type: "task" | "event", id: number, momentId: number, conn: Db = db(), now = new Date()): Promise<boolean> {
  return inTransaction(conn, async (tx) => {
    const changed =
      type === "task"
        ? await tx
            .updateTable("tasks")
            .set({ status: "done", done_at: now, done_source: "journal", done_moment_id: momentId, updated_at: now })
            .where("id", "=", id)
            .where("status", "=", "open")
            .returning("id")
            .execute()
        : await tx
            .updateTable("events")
            .set({ status: "done", done_source: "journal", done_moment_id: momentId, updated_at: now })
            .where("id", "=", id)
            .where("status", "=", "planned")
            .returning("id")
            .execute();
    if (changed.length === 0) return false;
    // A finished thing stops nudging. A reminder still to come is left as it is:
    // this close may be wrong, and undoing it could not bring the reminder back.
    await settleReminders(type === "task" ? { task_id: id } : { event_id: id }, "acknowledged", tx, ["sent"]);
    return true;
  });
}

/**
 * Takes back what `closeFromJournal` did: open (or planned) again, but only
 * while it is still done by one of these passages. Once you changed it by hand
 * it is yours, and false is returned.
 */
export async function reopenFromJournal(type: "task" | "event", id: number, momentIds: number[], conn: Db = db(), now = new Date()): Promise<boolean> {
  if (momentIds.length === 0) return false;
  const changed =
    type === "task"
      ? await conn
          .updateTable("tasks")
          .set({ status: "open", done_at: null, done_source: null, done_moment_id: null, updated_at: now })
          .where("id", "=", id)
          .where("status", "=", "done")
          .where("done_source", "=", "journal")
          .where("done_moment_id", "in", momentIds)
          .returning("id")
          .execute()
      : await conn
          .updateTable("events")
          .set({ status: "planned", done_source: null, done_moment_id: null, updated_at: now })
          .where("id", "=", id)
          .where("status", "=", "done")
          .where("done_source", "=", "journal")
          .where("done_moment_id", "in", momentIds)
          .returning("id")
          .execute();
  return changed.length > 0;
}
