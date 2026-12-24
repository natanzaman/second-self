import type { EntityRef, EntryChanges, EntryKind, EntryTick, Reminder, ScheduleItem, Suggestion, SuggestionDecision, SuggestionKind, SuggestionList, SuggestionProposal, SuggestionStatus, Task } from "@second-self/shared";
import { sql } from "kysely";
import { db, json, type Db } from "../db";
import type { EventRow, ReminderRow, SuggestionRow, TaskRow, TrackRow } from "../db/schema";
import { HttpError, invalid, notFound } from "../errors";
import { closeFromJournal, createEvent, createReminder, createTask, presentEvent, presentReminder, presentTask, reopenFromJournal } from "./actions";
import { findEntry } from "./entries";
import { RESOLVE_LOCK, entityRef, mergeEntities, survivor, survivors } from "./entities";
import { archiveGoal, rememberGoal } from "./memories";
import { addDays, localDate, localParts, zonedToUtc } from "./time";
import { acceptGoalTrack, acceptTrackOffer, archiveGoalTrack, entryMarkProblem, findTrack, markDayFromEntry, presentTrack, unmarkDayFromEntry } from "./tracks";

// The inbox. The system proposes; nothing becomes a task, a schedule item, a
// reminder or a track until you accept it. Every decision is kept on the
// suggestion beside the rule version that produced it, and that record is how
// the rules improve.

const PAGE = 50;

/** The rules behind a check-in that a reminder grew into. */
export const REMINDER_RULES = "reminders@1";

/**
 * What can be answered to a check-in:
 *   done  it happened: the reminder is closed, and its task or schedule item is marked done
 *   keep  still on: the reminder is set again for the same time tomorrow
 *   drop  let it go: the reminder is cancelled, and its task is dropped or its schedule item skipped
 */
export const CHECK_IN_OPTIONS = [
  { value: "done", label: "Done" },
  { value: "keep", label: "Still on, remind me tomorrow" },
  { value: "drop", label: "Let it go" },
];

const decided = (message: string) => new HttpError(409, "already_decided", message);

// --- reading -----------------------------------------------------------------------

/** Suggestions whose entry has been archived leave the inbox with it. */
const VISIBLE = sql`(s.entry_id IS NULL OR EXISTS (SELECT 1 FROM entries e WHERE e.id = s.entry_id AND e.archived_at IS NULL))`;

export async function pendingCount(conn: Db = db()): Promise<number> {
  const result = await sql<{ count: string }>`SELECT count(*) AS count FROM suggestions s WHERE s.status = 'pending' AND ${VISIBLE}`.execute(conn);
  return Number(result.rows[0]!.count);
}

/** Pending suggestions per entry, for the timeline and the entry screen. */
export async function pendingByEntry(entryIds: number[], conn: Db = db()): Promise<Map<number, number>> {
  if (entryIds.length === 0) return new Map();
  const rows = await conn
    .selectFrom("suggestions")
    .select(["entry_id", (eb) => eb.fn.countAll<string>().as("count")])
    .where("entry_id", "in", entryIds)
    .where("status", "=", "pending")
    .groupBy("entry_id")
    .execute();
  return new Map(rows.map((row) => [row.entry_id!, Number(row.count)]));
}

export async function listSuggestions(filter: { status: string; limit?: number; cursor?: string | null }, conn: Db = db()): Promise<SuggestionList> {
  const limit = Math.min(200, Math.max(1, filter.limit ?? PAGE));
  const before = filter.cursor ? Number(filter.cursor) : null;
  if (before !== null && !Number.isInteger(before)) throw invalid("That page does not exist.");

  const result = await sql<SuggestionRow>`
    SELECT s.* FROM suggestions s
    WHERE ${filter.status === "all" ? sql`true` : sql`s.status = ${filter.status}`} AND ${VISIBLE}
      ${before === null ? sql`` : sql`AND s.id < ${before}`}
    ORDER BY s.id DESC LIMIT ${limit + 1}`.execute(conn);

  const page = result.rows.slice(0, limit);
  return {
    suggestions: await presentSuggestions(page, conn),
    pending_count: await pendingCount(conn),
    next_cursor: result.rows.length > limit ? String(page.at(-1)!.id) : null,
  };
}

export async function presentSuggestions(rows: SuggestionRow[], conn: Db = db()): Promise<Suggestion[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const entryIds = [...new Set(rows.map((row) => row.entry_id).filter((id): id is number => id !== null))];
  const entries = entryIds.length ? await conn.selectFrom("entries").select(["id", "kind", "occurred_on"]).where("id", "in", entryIds).execute() : [];

  const entities = new Map<number, EntityRef>();
  const entityIds = [...new Set(rows.map((row) => row.entity_id).filter((id): id is number => id !== null))];
  for (const [id, entity] of await survivors(entityIds, conn)) entities.set(id, entityRef(entity));

  // What accepting made: the newest of each, since an undone and re-accepted suggestion makes them again.
  const made = { tasks: new Map<number, number>(), events: new Map<number, number>(), reminders: new Map<number, number>() };
  for (const table of ["tasks", "events", "reminders"] as const) {
    const found = await conn.selectFrom(table).select(["id", "suggestion_id"]).where("suggestion_id", "in", ids).orderBy("id").execute();
    for (const row of found) made[table].set(row.suggestion_id!, row.id);
  }
  // A goal's or a track offer's track: one per suggestion, brought back when it is accepted again.
  const tracks = new Map((await conn.selectFrom("tracks").select(["id", "suggestion_id"]).where("suggestion_id", "in", ids).execute()).map((row) => [row.suggestion_id!, row.id]));

  return rows.map((row) => {
    const entry = entries.find((candidate) => candidate.id === row.entry_id);
    let result: Suggestion["result"] = null;
    if (row.status === "accepted") {
      result = {};
      if (made.tasks.has(row.id)) result.task_id = made.tasks.get(row.id);
      if (made.events.has(row.id)) result.event_id = made.events.get(row.id);
      if (made.reminders.has(row.id)) result.reminder_id = made.reminders.get(row.id);
      if (row.core_memory_id !== null) result.core_memory_id = row.core_memory_id;
      if ((row.kind === "goal" || row.kind === "track") && tracks.has(row.id)) result.track_id = tracks.get(row.id);
    } else if (row.status === "pending" && row.kind === "track" && tracks.has(row.id)) {
      // An undone track offer: accepting it again brings this track back, with the shape it has.
      result = { track_id: tracks.get(row.id) };
    }
    return {
      id: row.id,
      kind: row.kind as SuggestionKind,
      status: row.status as SuggestionStatus,
      title: row.title,
      quote: row.quote,
      proposal: row.proposal as SuggestionProposal,
      moment_id: row.moment_id,
      entry_id: row.entry_id,
      entry_kind: (entry?.kind as EntryKind | undefined) ?? null,
      occurred_on: entry?.occurred_on ?? null,
      entity: row.entity_id !== null ? (entities.get(row.entity_id) ?? null) : null,
      rule_version: row.rule_version,
      edited: row.edited,
      decision: row.decision,
      result,
      created_at: row.created_at.toISOString(),
      decided_at: row.decided_at ? row.decided_at.toISOString() : null,
    };
  });
}

// --- deciding ----------------------------------------------------------------------

interface Made {
  task?: TaskRow;
  event?: EventRow;
  reminder?: ReminderRow;
  track?: TrackRow;
}

async function lock(id: number, tx: Db): Promise<SuggestionRow> {
  const row = Number.isInteger(id) ? await tx.selectFrom("suggestions").selectAll().where("id", "=", id).forUpdate().executeTakeFirst() : undefined;
  if (!row) throw notFound();
  return row;
}

function requirePending(row: SuggestionRow): void {
  if (row.status === "pending") return;
  if (row.status === "withdrawn") throw decided("The entry this came from was read again, so this suggestion no longer stands.");
  throw decided(row.status === "accepted" ? "This one has already been accepted." : "This one has already been dismissed.");
}

async function respond(row: SuggestionRow, made: Made, conn: Db): Promise<SuggestionDecision> {
  const decision: SuggestionDecision = { suggestion: (await presentSuggestions([row], conn))[0]! };
  if (made.task) decision.task = (await presentTask(made.task, conn)) as Task;
  if (made.event) decision.event = (await presentEvent(made.event, conn)) as ScheduleItem;
  if (made.reminder) decision.reminder = (await presentReminder(made.reminder, conn)) as Reminder;
  if (made.track) decision.track = await presentTrack(made.track, localDate(new Date(), await ownerZone(conn)), conn);
  return decision;
}

/** The fields of `changes` that actually differ from what was proposed. */
function realChanges(row: SuggestionRow, changes: SuggestionProposal): Record<string, unknown> {
  const proposed: Record<string, unknown> = { title: row.title, ...row.proposal };
  const differing: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) continue;
    if (JSON.stringify(value ?? null) !== JSON.stringify(proposed[key] ?? null)) differing[key] = value;
  }
  return differing;
}

async function acceptIn(tx: Db, id: number, changes: SuggestionProposal, now: Date): Promise<{ row: SuggestionRow; made: Made }> {
  const row = await lock(id, tx);
  requirePending(row);

  const edits = realChanges(row, changes);
  const final = { ...(row.proposal as SuggestionProposal), ...edits } as SuggestionProposal;
  const title = (final.title ?? row.title).trim();
  if (!title) throw invalid("Give it a title.");

  const made: Made = {};
  let coreMemoryId: number | null = null;
  let standing: Record<string, unknown> | null = null;

  switch (row.kind) {
    case "task":
      made.task = await createTask({ title, notes: final.notes, due_on: final.due_on, suggestion_id: row.id }, tx);
      break;
    case "reminder":
      if (!final.remind_at) throw invalid("Give the reminder a date and time before accepting it.");
      made.reminder = await createReminder({ title, remind_at: final.remind_at, suggestion_id: row.id }, tx, now);
      break;
    case "schedule_block":
      if (!final.date) throw invalid("Pick a day for it before accepting it.");
      made.event = await createEvent(
        { title, date: final.date, start_time: final.start_time, end_time: final.end_time, part_of_day: final.part_of_day, suggestion_id: row.id },
        tx,
      );
      break;
    case "goal": {
      // A goal is a belief about you, so it is kept as a core memory, like one you
      // mark yourself, standing on the passage it came from (src/domain/memories.ts).
      const memory = { id: await rememberGoal(tx, row, title) };
      coreMemoryId = memory.id;
      // And it is kept as a goal track, which its first step belongs to (src/domain/tracks.ts).
      made.track = await acceptGoalTrack(tx, row, { title, core_memory_id: memory.id, today: localDate(now, await ownerZone(tx)) });
      const firstStep = final.first_step?.trim();
      if (firstStep) made.task = await createTask({ title: firstStep, suggestion_id: row.id, core_memory_id: memory.id, track_id: made.track.id }, tx);
      break;
    }
    case "track":
      // An offer to start keeping track of something: made as POST /api/tracks makes one (src/domain/tracks.ts).
      // Accepted again after an undo, the track it made comes back, and the decision is what stands on it.
      ({ track: made.track, decision: standing } = await acceptTrackOffer(tx, row, { ...final, title }, changes, localDate(now, await ownerZone(tx))));
      break;
    case "done_check":
      // What an entry seemed to say was done, confirmed: applied as a certain match would be.
      await applyDoneCheck(tx, row, final, now);
      break;
    default:
      throw invalid("This one is a question. Answer it instead.");
  }

  const decision = standing ?? edits;
  const edited = Object.keys(decision).length > 0;
  const updated = await tx
    .updateTable("suggestions")
    .set({ status: "accepted", edited, decision: edited ? json(decision) : null, core_memory_id: coreMemoryId, decided_at: now, updated_at: now })
    .where("id", "=", row.id)
    .returningAll()
    .executeTakeFirstOrThrow();
  return { row: updated, made };
}

/** Accept as proposed, or with `changes`, which makes it an edit. */
export async function acceptSuggestion(id: number, changes: SuggestionProposal = {}, now = new Date()): Promise<SuggestionDecision> {
  const { row, made } = await db().transaction().execute((tx) => acceptIn(tx, id, changes, now));
  return respond(row, made, db());
}

/** A whole plan in one tap. All of them, or none. */
export async function acceptSuggestions(ids: number[], now = new Date()): Promise<SuggestionDecision[]> {
  const unique = [...new Set(ids)];
  let accepted: { row: SuggestionRow; made: Made }[];
  try {
    accepted = await db().transaction().execute(async (tx) => {
      const done = [];
      for (const id of unique) done.push(await acceptIn(tx, id, {}, now));
      return done;
    });
  } catch (error) {
    if (error instanceof HttpError && unique.length > 1) throw new HttpError(error.status, error.code, `${error.message} Nothing was accepted.`);
    throw error;
  }
  return Promise.all(accepted.map(({ row, made }) => respond(row, made, db())));
}

export async function dismissSuggestion(id: number, now = new Date()): Promise<SuggestionDecision> {
  const row = await db().transaction().execute(async (tx) => {
    const current = await lock(id, tx);
    requirePending(current);
    return tx.updateTable("suggestions").set({ status: "dismissed", decided_at: now, updated_at: now }).where("id", "=", id).returningAll().executeTakeFirstOrThrow();
  });
  return respond(row, {}, db());
}

/** The owner's time zone. There is one owner. */
export async function ownerZone(conn: Db = db()): Promise<string> {
  const owner = await conn.selectFrom("users").select("time_zone").orderBy("id").executeTakeFirst();
  return owner?.time_zone ?? "UTC";
}

/** Answers a question or a check-in with one of its choices. */
export async function answerSuggestion(id: number, value: string, now = new Date()): Promise<SuggestionDecision> {
  const row = await db().transaction().execute(async (tx) => {
    // Before the suggestion's own lock, in the order resolve takes them: a merge
    // needs this one too, and resolve may be withdrawing this very question.
    if (value.startsWith("merge:")) await sql`SELECT pg_advisory_xact_lock(${RESOLVE_LOCK})`.execute(tx);
    const current = await lock(id, tx);
    if (current.kind !== "question" && current.kind !== "check_in") throw invalid("Only a question can be answered. Accept or dismiss this one.");
    requirePending(current);
    const options = (current.proposal as SuggestionProposal).options ?? [];
    if (!options.some((option) => option.value === value)) throw invalid("That is not one of the choices.");

    if (current.kind === "question") await answerQuestion(current, value, tx);
    else await answerCheckIn(current, value, tx, now);

    return tx
      .updateTable("suggestions")
      .set({ status: "accepted", decision: json({ value }), decided_at: now, updated_at: now })
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirstOrThrow();
  });
  return respond(row, {}, db());
}

/**
 * A question about who someone is. "merge:<id>" says the provisional entity is
 * the same as that one; "separate" says it is someone new. Any other choice the
 * rules may offer is recorded as answered and changes nothing by itself.
 */
async function answerQuestion(row: SuggestionRow, value: string, tx: Db): Promise<void> {
  if (row.entity_id === null) return;
  const merge = value.match(/^merge:(\d+)$/);
  if (merge) {
    const target = await tx.selectFrom("entities").select("id").where("id", "=", Number(merge[1])).executeTakeFirst();
    if (!target) throw invalid("The one to merge into no longer exists.");
    const into = await survivor(target.id, tx);
    const provisional = await survivor(row.entity_id, tx);
    if (provisional.id !== into.id) await mergeEntities(provisional.id, into.id, tx);
  } else if (value === "separate") {
    await tx.updateTable("entities").set({ user_edited_at: new Date(), updated_at: new Date() }).where("id", "=", row.entity_id).execute();
  }
}

async function answerCheckIn(row: SuggestionRow, value: string, tx: Db, now: Date): Promise<void> {
  const reminder = row.reminder_id !== null ? await tx.selectFrom("reminders").selectAll().where("id", "=", row.reminder_id).executeTakeFirst() : undefined;
  if (!reminder) return;

  if (value === "keep") {
    // The same clock time, tomorrow, in your own time zone.
    const zone = await ownerZone(tx);
    const next = zonedToUtc(addDays(localDate(now, zone), 1), localParts(reminder.remind_at, zone).time, zone);
    await tx
      .updateTable("reminders")
      .set({ status: "scheduled", remind_at: next, sent_count: 0, last_sent_at: null, next_nudge_at: null, acknowledged_at: null, updated_at: now })
      .where("id", "=", reminder.id)
      .execute();
    return;
  }

  if (value === "done") {
    await tx.updateTable("reminders").set({ status: "acknowledged", acknowledged_at: now, next_nudge_at: null, updated_at: now }).where("id", "=", reminder.id).execute();
    if (reminder.task_id !== null) {
      await tx.updateTable("tasks").set({ status: "done", done_at: now, done_source: "you", done_moment_id: null, updated_at: now }).where("id", "=", reminder.task_id).where("status", "=", "open").execute();
    }
    if (reminder.event_id !== null) {
      await tx.updateTable("events").set({ status: "done", done_source: "you", done_moment_id: null, updated_at: now }).where("id", "=", reminder.event_id).where("status", "=", "planned").execute();
    }
  } else if (value === "drop") {
    await tx.updateTable("reminders").set({ status: "cancelled", next_nudge_at: null, updated_at: now }).where("id", "=", reminder.id).execute();
    if (reminder.task_id !== null) await tx.updateTable("tasks").set({ status: "dropped", updated_at: now }).where("id", "=", reminder.task_id).where("status", "=", "open").execute();
    if (reminder.event_id !== null) await tx.updateTable("events").set({ status: "skipped", updated_at: now }).where("id", "=", reminder.event_id).where("status", "=", "planned").execute();
  }
}

/**
 * Undo. The suggestion goes back to pending, and whatever accepting it made is
 * put aside, not deleted: an open task is dropped, a planned schedule item is
 * skipped, a live reminder is cancelled, a goal and its track, or a track offer's track, are archived. An answer to a
 * question or check-in cannot be taken back this way.
 */
export async function reopenSuggestion(id: number, now = new Date()): Promise<SuggestionDecision> {
  const row = await db().transaction().execute(async (tx) => {
    const current = await lock(id, tx);
    if (current.status === "pending") return current;
    if (current.status === "withdrawn") throw decided("The entry this came from was read again, so this suggestion no longer stands.");
    if (current.status === "accepted" && (current.kind === "question" || current.kind === "check_in")) {
      throw new HttpError(409, "not_reversible", "An answer cannot be taken back. Change what it did directly.");
    }

    if (current.status === "accepted") {
      await tx.updateTable("tasks").set({ status: "dropped", updated_at: now }).where("suggestion_id", "=", id).where("status", "=", "open").execute();
      await tx.updateTable("events").set({ status: "skipped", updated_at: now }).where("suggestion_id", "=", id).where("status", "=", "planned").execute();
      await tx.updateTable("reminders").set({ status: "cancelled", next_nudge_at: null, updated_at: now }).where("suggestion_id", "=", id).where("status", "in", ["scheduled", "sent"]).execute();
      if (current.core_memory_id !== null) await archiveGoal(tx, current.core_memory_id);
      if (current.kind === "goal" || current.kind === "track") await archiveGoalTrack(tx, id, now);
      if (current.kind === "done_check") await undoDoneCheck(tx, current, now);
    }
    // The link to a goal's core memory stays, so accepting it again brings that one back.
    return tx
      .updateTable("suggestions")
      .set({ status: "pending", edited: false, decision: null, decided_at: null, updated_at: now })
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirstOrThrow();
  });
  return respond(row, {}, db());
}

// --- done checks: what an entry seemed to say was done ---------------------------------

const changedSince = (message: string) => new HttpError(409, "changed", message);

/**
 * Applies a confirmed done check with the rules of a certain match: a track's
 * day is marked from the entry (never over a mark, refused when you have marked
 * that day since), an open task or planned item is closed. On a counted track
 * with no amount said, "yes" records the full daily count, as "kept" does.
 */
async function applyDoneCheck(tx: Db, row: SuggestionRow, final: SuggestionProposal, now: Date): Promise<void> {
  if (row.moment_id === null || !final.target || !final.target_id) throw invalid("This check no longer says what it is about.");
  if (final.target === "task" || final.target === "event") {
    if (!(await closeFromJournal(final.target, final.target_id, row.moment_id, tx, now))) {
      throw changedSince(final.target === "task" ? "That task is no longer open: it was closed or changed since." : "That is no longer on the schedule as planned: it was changed since.");
    }
    return;
  }
  const track = await findTrack(final.target_id, tx);
  const today = localDate(now, await ownerZone(tx));
  const day = final.day ?? null;
  if (!day) throw invalid("This check has no day.");
  const problem = entryMarkProblem(track, day, today);
  if (problem) throw changedSince(`That day cannot be marked now: ${problem}.`);
  const existing = await tx.selectFrom("track_days").select("id").where("track_id", "=", track.id).where("day", "=", day).executeTakeFirst();
  if (existing) throw changedSince("That day has been marked since. It is left as it is.");
  if (track.kind === "avoid") {
    // A kept day is kept already: nothing to write.
    if (final.state === "slipped") await markDayFromEntry(track, day, { state: "slipped", amount: null }, row.moment_id, today, tx);
    return;
  }
  const target = track.target_per_day === null ? null : Number(track.target_per_day);
  const amount = target === null ? null : (final.amount ?? target);
  if (!(await markDayFromEntry(track, day, { state: "kept", amount }, row.moment_id, today, tx))) throw changedSince("That day has been marked since. It is left as it is.");
}

/** Undo of a confirmed done check: what accepting did is taken back, while it still stands as it left it. */
async function undoDoneCheck(tx: Db, row: SuggestionRow, now: Date): Promise<void> {
  const proposal = { ...(row.proposal as SuggestionProposal), ...((row.decision ?? {}) as SuggestionProposal) };
  if (row.moment_id === null || !proposal.target || !proposal.target_id) return;
  if (proposal.target === "track" && !proposal.day) return;
  if (proposal.target === "task" || proposal.target === "event") {
    if (!(await reopenFromJournal(proposal.target, proposal.target_id, [row.moment_id], tx, now))) throw changedSince("It has been changed by hand since, so it is left as it is.");
    return;
  }
  const mark = await tx
    .selectFrom("track_days")
    .select("id")
    .where("track_id", "=", proposal.target_id)
    .where("day", "=", proposal.day ?? "")
    .where("source", "=", "entry")
    .where("moment_id", "=", row.moment_id)
    .executeTakeFirst();
  if (mark) {
    await unmarkDayFromEntry(mark.id, [row.moment_id], tx);
    return;
  }
  // An avoid day confirmed kept wrote nothing; anything else has been changed by hand since.
  const track = await findTrack(proposal.target_id, tx);
  if (!(track.kind === "avoid" && proposal.state !== "slipped")) throw changedSince("That day has been changed by hand since, so it is left as it is.");
}

// --- what an entry changed ---------------------------------------------------------------

interface RecordedTick {
  kind: EntryTick["kind"];
  id: number;
  item_id: number | null;
  track_id: number | null;
  day: string | null;
  title: string;
  state: "kept" | "slipped" | null;
  amount: number | null;
}

/**
 * What the evening match applied for this entry, as its runs recorded it, oldest
 * first, each once. What a later reading took back by itself is not listed.
 */
async function recordedTicks(entryId: number, conn: Db): Promise<RecordedTick[]> {
  const runs = await conn.selectFrom("pipeline_runs").select("output").where("entry_id", "=", entryId).where("pass", "=", "propose").where("status", "=", "succeeded").orderBy("id").execute();
  const ticks = new Map<string, RecordedTick>();
  for (const run of runs) {
    const match = (run.output as { evening_match?: { matched?: Record<string, unknown>[]; track_ticks?: Record<string, unknown>[]; taken_back?: { kind: string; id: number }[] } }).evening_match;
    for (const gone of match?.taken_back ?? []) ticks.delete(`${gone.kind}:${gone.id}`);
    for (const made of match?.matched ?? []) {
      const [kind, id] = String(made.target).split(":");
      if ((kind !== "task" && kind !== "event") || !Number(id)) continue;
      ticks.set(`${kind}:${id}`, { kind, id: Number(id), item_id: Number(made.item_id) || null, track_id: null, day: null, title: String(made.title ?? ""), state: null, amount: null });
    }
    for (const made of match?.track_ticks ?? []) {
      const id = Number(made.track_day_id);
      if (!id) continue;
      ticks.set(`track_day:${id}`, {
        kind: "track_day",
        id,
        item_id: Number(made.item_id) || null,
        track_id: Number(made.track_id) || null,
        day: typeof made.day === "string" ? made.day : null,
        title: String(made.title ?? ""),
        state: made.state === "kept" || made.state === "slipped" ? made.state : null,
        amount: typeof made.amount === "number" ? made.amount : null,
      });
    }
  }
  // Marks no run of this entry recorded: a run that stopped before it was saved, or a day another entry
  // had ticked and this one says too.
  for (const { moment_id: _moment, ...mark } of await standingMarks(entryId, conn)) {
    if (!ticks.has(`${mark.kind}:${mark.id}`)) ticks.set(`${mark.kind}:${mark.id}`, { ...mark, item_id: null });
  }
  return [...ticks.values()];
}

/** A mark an entry left by itself, as it stands now. */
export interface EntryMark {
  kind: EntryTick["kind"];
  /** The track_days row, the task or the event. */
  id: number;
  moment_id: number;
  title: string;
  track_id: number | null;
  day: string | null;
  state: "kept" | "slipped" | null;
  amount: number | null;
}

/**
 * What stands because this entry said so and nobody confirmed it: the days,
 * tasks and schedule items still pointing at one of its passages. What you
 * changed by hand no longer points at one, and what you confirmed through a
 * done check is left out: both are yours.
 */
export async function standingMarks(entryId: number, conn: Db = db()): Promise<EntryMark[]> {
  const moments = await momentsOf(entryId, conn);
  if (moments.length === 0) return [];
  const accepted = await conn.selectFrom("suggestions").select(["moment_id", "proposal", "decision"]).where("kind", "=", "done_check").where("status", "=", "accepted").where("moment_id", "in", moments).execute();
  const confirmed = new Set(
    accepted.map((check) => {
      const said = { ...(check.proposal as SuggestionProposal), ...((check.decision ?? {}) as SuggestionProposal) };
      return `${said.target}:${said.target_id}@${said.target === "track" ? said.day : ""}/${check.moment_id}`;
    }),
  );
  const days = await conn
    .selectFrom("track_days")
    .innerJoin("tracks", "tracks.id", "track_days.track_id")
    .select(["track_days.id", "track_days.moment_id", "track_days.track_id", "track_days.day", "track_days.state", "track_days.amount", "tracks.title"])
    .where("track_days.source", "=", "entry")
    .where("track_days.moment_id", "in", moments)
    .orderBy("track_days.id")
    .execute();
  const closed = async (table: "tasks" | "events") =>
    conn.selectFrom(table).select(["id", "title", "done_moment_id"]).where("status", "=", "done").where("done_source", "=", "journal").where("done_moment_id", "in", moments).orderBy("id").execute();

  const marks: EntryMark[] = [];
  for (const kind of ["task", "event"] as const) {
    for (const row of await closed(kind === "task" ? "tasks" : "events")) {
      if (confirmed.has(`${kind}:${row.id}@/${row.done_moment_id}`)) continue;
      marks.push({ kind, id: row.id, moment_id: row.done_moment_id!, title: row.title, track_id: null, day: null, state: null, amount: null });
    }
  }
  for (const row of days) {
    if (confirmed.has(`track:${row.track_id}@${row.day}/${row.moment_id}`)) continue;
    const state = row.state === "kept" || row.state === "slipped" ? row.state : null;
    marks.push({ kind: "track_day", id: row.id, moment_id: row.moment_id!, title: row.title, track_id: row.track_id, day: row.day, state, amount: row.amount === null ? null : Number(row.amount) });
  }
  return marks;
}

const momentsOf = async (entryId: number, conn: Db): Promise<number[]> => (await conn.selectFrom("moments").select("id").where("entry_id", "=", entryId).execute()).map((row) => row.id);

/** GET /api/entries/:id/changes: what the entry ticked or closed by itself, and its done checks still waiting. */
export async function entryChanges(entryId: number, conn: Db = db()): Promise<EntryChanges> {
  const entry = await findEntry(entryId, conn);
  const moments = new Set(await momentsOf(entry.id, conn));
  const recorded = await recordedTicks(entry.id, conn);
  const itemIds = recorded.map((tick) => tick.item_id).filter((id): id is number => id !== null);
  const quotes = new Map(itemIds.length ? (await conn.selectFrom("extracted_items").select(["id", "quote"]).where("id", "in", itemIds).execute()).map((row) => [row.id, row.quote]) : []);

  const ticks: EntryTick[] = [];
  for (const tick of recorded) {
    let undone = true;
    if (tick.kind === "track_day") {
      const row = await conn.selectFrom("track_days").select(["source", "moment_id"]).where("id", "=", tick.id).executeTakeFirst();
      undone = !(row && row.source === "entry" && row.moment_id !== null && moments.has(row.moment_id));
    } else {
      const row = await conn.selectFrom(tick.kind === "task" ? "tasks" : "events").select(["status", "done_source", "done_moment_id"]).where("id", "=", tick.id).executeTakeFirst();
      undone = !(row && row.status === "done" && row.done_source === "journal" && row.done_moment_id !== null && moments.has(row.done_moment_id));
    }
    ticks.push({ kind: tick.kind, id: tick.id, track_id: tick.track_id, day: tick.day, title: tick.title, state: tick.state, amount: tick.amount, quote: tick.item_id !== null ? (quotes.get(tick.item_id) ?? null) : null, undone });
  }
  const pending = await conn.selectFrom("suggestions").selectAll().where("entry_id", "=", entry.id).where("kind", "=", "done_check").where("status", "=", "pending").orderBy("id").execute();
  return { ticks, checks: await presentSuggestions(pending, conn) };
}

/**
 * POST /api/entries/:id/changes/undo: takes back one thing the entry ticked or
 * closed by itself, for good: the entry read again leaves it alone. Refused
 * (409) once it no longer stands as the entry left it.
 */
export async function undoEntryChange(entryId: number, change: { kind: EntryTick["kind"]; id: number }, now = new Date()): Promise<EntryChanges> {
  const entry = await findEntry(entryId);
  const recorded = await recordedTicks(entry.id, db());
  const tick = recorded.find((made) => made.kind === change.kind && made.id === change.id);
  if (!tick) throw notFound();
  await db()
    .transaction()
    .execute(async (tx) => {
      const moments = await momentsOf(entry.id, tx);
      const undone = change.kind === "track_day" ? await unmarkDayFromEntry(change.id, moments, tx) : await reopenFromJournal(change.kind, change.id, moments, tx, now);
      if (!undone) throw changedSince("It has been undone or changed by hand since, so it is left as it is.");
      // Remembered, so that reading the entry again does not do it again.
      const target = tick.kind === "track_day" ? { target: "track", target_id: tick.track_id, day: tick.day } : { target: tick.kind, target_id: tick.id, day: null };
      if (target.target_id === null || (target.target === "track" && target.day === null)) return;
      await tx.insertInto("undone_matches").values({ entry_id: entry.id, ...target, target_id: target.target_id }).onConflict((conflict) => conflict.doNothing()).execute();
    });
  return entryChanges(entry.id);
}
