import {
  MEMORY_LEVEL_NAMES,
  type AddEvidenceRequest,
  type CoreMemory,
  type CoreMemoryDetail,
  type CoreMemoryList,
  type CreateMemoryRequest,
  type Evidence,
  type EvidenceStance,
  type LevelChange,
  type LifeCycle,
  type MemoryKind,
  type MemoryLevel,
  type MemoryRef,
  type UpdateMemoryRequest,
  type Verdict,
} from "@second-self/shared";
import { sql } from "kysely";
import { db, type Db } from "../db";
import type { CoreMemoriesTable } from "../db/schema";
import { HttpError, invalid, notFound } from "../errors";
import type { Selectable } from "kysely";

// Core memories made by hand. You mark a passage ("remember this"), or accept
// a goal in the inbox; nothing here is automatic, and nothing is concluded
// about you. A core memory always stands on at least one passage, and every
// change of level is written down with its reason and the rules that made it
// ("manual": you did). Nothing is deleted except a single passage you remove.

type MemoryRow = Selectable<CoreMemoriesTable>;

/** The rules behind a level you set yourself. */
export const MANUAL = "manual";
/** Where a core memory you make starts: live right now. */
const START_LEVEL = 3;

export const REASONS = {
  marked: "Marked by you",
  set: "Set by you",
  archived: "Archived by you",
  restored: "Brought back by you",
  goalReopened: "The goal was reopened in the inbox",
  goalAccepted: "The goal was accepted again in the inbox",
};

const STATEMENT_MISSING = "Write the statement: one sentence, in your words.";
const QUOTE_NOT_THERE = "That quote isn't in the passage. Copy the words exactly as they are there.";

/** Spacing aside: runs of whitespace are one space, and the ends are trimmed. */
export function normalise(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function statementOf(text: string | undefined): string {
  const statement = normalise(text ?? "");
  if (!statement) throw invalid(STATEMENT_MISSING);
  if (statement.length > 300) throw invalid("Keep the statement to one sentence.");
  return statement;
}

const noteOf = (text: string | null | undefined): string | null => (text == null ? null : normalise(text) || null);

// --- reading -------------------------------------------------------------------------

interface MomentRecord {
  id: number;
  text: string;
  active: boolean;
  entry_id: number;
  asset_id: number;
  occurred_on: string;
}

async function momentFor(id: number, conn: Db): Promise<MomentRecord> {
  const row = await conn
    .selectFrom("moments as m")
    .innerJoin("entries as e", "e.id", "m.entry_id")
    .select(["m.id", "m.text", "m.active", "m.entry_id", "m.asset_id", "e.occurred_on"])
    .where("m.id", "=", id)
    .executeTakeFirst();
  if (!row) throw invalid("That passage doesn't exist.");
  if (!row.active) throw invalid("That passage was replaced when the entry was read again. Open the entry and choose it there.");
  return row;
}

/** The quote to keep: the words given, if they are part of the moment, or the whole moment. */
function quoteFrom(moment: MomentRecord, given: string | undefined): string {
  const quote = normalise(given ?? "");
  if (!quote) return moment.text.trim();
  if (!normalise(moment.text).includes(quote)) throw invalid(QUOTE_NOT_THERE);
  return quote;
}

async function lock(id: number, tx: Db): Promise<MemoryRow> {
  const row = Number.isSafeInteger(id) ? await tx.selectFrom("core_memories").selectAll().where("id", "=", id).forUpdate().executeTakeFirst() : undefined;
  if (!row) throw notFound();
  return row;
}

function asLevel(value: number | null): MemoryLevel | null {
  return value === null ? null : ((Math.min(4, Math.max(0, value)) as MemoryLevel));
}

export async function presentMemories(rows: MemoryRow[], conn: Db = db()): Promise<CoreMemory[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const counts = await conn
    .selectFrom("evidence")
    .select(["core_memory_id", (eb) => eb.fn.countAll<string>().as("count")])
    .where("core_memory_id", "in", ids)
    .groupBy("core_memory_id")
    .execute();
  // A goal from the inbox: the suggestion points at what accepting it made, and keeps pointing after it is reopened.
  const goals = await conn.selectFrom("suggestions").select(["id", "core_memory_id"]).where("core_memory_id", "in", ids).where("kind", "=", "goal").orderBy("id").execute();
  // Before that link was kept, the goal's first step still said where it came from.
  const steps = await conn.selectFrom("tasks").select(["suggestion_id", "core_memory_id"]).where("core_memory_id", "in", ids).where("suggestion_id", "is not", null).execute();

  return rows.map((row) => {
    const goal = goals.find((candidate) => candidate.core_memory_id === row.id)?.id ?? steps.find((candidate) => candidate.core_memory_id === row.id)?.suggestion_id ?? null;
    const fromGoal = goal !== null || (row.kind === "goal" && row.rule_version !== MANUAL);
    const level = asLevel(row.level)!;
    return {
      id: row.id,
      statement: row.statement,
      kind: row.kind as MemoryKind,
      level,
      level_name: MEMORY_LEVEL_NAMES[level],
      level_reason: row.level_reason,
      rule_version: row.rule_version,
      life_cycle: row.life_cycle as LifeCycle,
      verdict: row.verdict as Verdict | null,
      first_seen_on: row.first_seen_on,
      last_seen_on: row.last_seen_on,
      evidence_count: Number(counts.find((count) => count.core_memory_id === row.id)?.count ?? 0),
      origin: fromGoal ? { by: "goal", suggestion_id: goal } : { by: "you" },
      created_at: row.created_at.toISOString(),
      updated_at: row.updated_at.toISOString(),
    };
  });
}

async function evidenceFor(id: number, conn: Db): Promise<Evidence[]> {
  const rows = await conn
    .selectFrom("evidence as ev")
    .innerJoin("moments as m", "m.id", "ev.moment_id")
    .innerJoin("entries as e", "e.id", "m.entry_id")
    .select(["ev.id", "ev.stance", "ev.quote", "ev.note", "ev.moment_id", "m.entry_id", "m.asset_id", "m.active", "e.occurred_on", "ev.created_at"])
    .where("ev.core_memory_id", "=", id)
    .orderBy("e.occurred_on")
    .orderBy("ev.id")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    stance: row.stance as EvidenceStance,
    quote: row.quote,
    note: row.note,
    moment_id: row.moment_id,
    entry_id: row.entry_id,
    input_id: row.asset_id,
    occurred_on: row.occurred_on,
    current: row.active,
    created_at: row.created_at.toISOString(),
  }));
}

async function levelChangesFor(id: number, conn: Db): Promise<LevelChange[]> {
  const rows = await conn.selectFrom("level_changes").selectAll().where("core_memory_id", "=", id).orderBy("id").execute();
  return rows.map((row) => ({
    id: row.id,
    old_level: asLevel(row.old_level),
    new_level: asLevel(row.new_level)!,
    reason: row.reason,
    rule_version: row.rule_version,
    created_at: row.created_at.toISOString(),
  }));
}

export async function memoryDetail(id: number, conn: Db = db()): Promise<CoreMemoryDetail> {
  const row = Number.isSafeInteger(id) ? await conn.selectFrom("core_memories").selectAll().where("id", "=", id).executeTakeFirst() : undefined;
  if (!row) throw notFound();
  return { memory: (await presentMemories([row], conn))[0]!, evidence: await evidenceFor(id, conn), level_changes: await levelChangesFor(id, conn) };
}

/** Most recently supported first. Archived ones only when asked for, and then only those. */
export async function listMemories(filter: { kind: string | null; archived: boolean }, conn: Db = db()): Promise<CoreMemoryList> {
  let query = conn.selectFrom("core_memories").selectAll().where("life_cycle", filter.archived ? "=" : "<>", "archived");
  if (filter.kind) query = query.where("kind", "=", filter.kind);
  const rows = await query.orderBy(sql`last_seen_on DESC NULLS LAST`).orderBy("id", "desc").execute();
  const archived = await conn.selectFrom("core_memories").select((eb) => eb.fn.countAll<string>().as("count")).where("life_cycle", "=", "archived").executeTakeFirstOrThrow();
  return { memories: await presentMemories(rows, conn), archived_count: Number(archived.count) };
}

/** Core memories that are not archived, for the status screen. */
export async function memoryCount(conn: Db = db()): Promise<number> {
  const row = await conn.selectFrom("core_memories").select((eb) => eb.fn.countAll<string>().as("count")).where("life_cycle", "<>", "archived").executeTakeFirstOrThrow();
  return Number(row.count);
}

/** Which core memories each moment backs, for a single entry: one query, however many moments. */
export async function memoriesForMoments(momentIds: number[], conn: Db = db()): Promise<Map<number, MemoryRef[]>> {
  const grouped = new Map<number, MemoryRef[]>();
  if (momentIds.length === 0) return grouped;
  const rows = await conn
    .selectFrom("evidence as ev")
    .innerJoin("core_memories as c", "c.id", "ev.core_memory_id")
    .select(["ev.moment_id", "c.id", "c.statement", "c.life_cycle"])
    .where("ev.moment_id", "in", momentIds)
    .orderBy("c.id")
    .execute();
  for (const row of rows) {
    const list = grouped.get(row.moment_id) ?? [];
    if (!list.some((ref) => ref.id === row.id)) list.push({ id: row.id, statement: row.statement, archived: row.life_cycle === "archived" });
    grouped.set(row.moment_id, list);
  }
  return grouped;
}

// --- writing -------------------------------------------------------------------------

/** Writes the change down, then makes it. */
async function setLevel(tx: Db, memory: MemoryRow, level: MemoryLevel, reason: string, extra: { life_cycle?: string } = {}, created = false): Promise<void> {
  await tx.insertInto("level_changes").values({ core_memory_id: memory.id, old_level: created ? null : memory.level, new_level: level, reason, rule_version: MANUAL }).execute();
  await tx
    .updateTable("core_memories")
    .set({ level, level_reason: reason, rule_version: MANUAL, updated_at: new Date(), ...extra })
    .where("id", "=", memory.id)
    .execute();
}

/** The first and last days a passage supports it. A contradicting passage stays visible but moves neither. */
async function refreshSeen(id: number, tx: Db): Promise<void> {
  const span = await sql<{ first: string | null; last: string | null; supporting: string }>`
    SELECT min(e.occurred_on) FILTER (WHERE ev.stance = 'supports') AS first,
           max(e.occurred_on) FILTER (WHERE ev.stance = 'supports') AS last,
           count(*) FILTER (WHERE ev.stance = 'supports') AS supporting
    FROM evidence ev JOIN moments m ON m.id = ev.moment_id JOIN entries e ON e.id = m.entry_id
    WHERE ev.core_memory_id = ${id}`.execute(tx);
  const row = span.rows[0];
  if (!row || Number(row.supporting) === 0) return;
  await tx.updateTable("core_memories").set({ first_seen_on: row.first, last_seen_on: row.last, updated_at: new Date() }).where("id", "=", id).execute();
}

/** Adds one passage to a core memory, unless that same passage is already there. True when it was added. */
async function addPassage(tx: Db, memoryId: number, moment: Pick<MomentRecord, "id">, quote: string, note: string | null, stance: EvidenceStance = "supports"): Promise<boolean> {
  const existing = await tx.selectFrom("evidence").select(["id", "quote"]).where("core_memory_id", "=", memoryId).where("moment_id", "=", moment.id).execute();
  if (existing.some((row) => normalise(row.quote) === normalise(quote))) return false;
  await tx.insertInto("evidence").values({ core_memory_id: memoryId, moment_id: moment.id, quote, note, stance }).execute();
  return true;
}

async function insertMemory(tx: Db, values: { statement: string; kind: string; day: string | null }): Promise<MemoryRow> {
  const memory = await tx
    .insertInto("core_memories")
    .values({
      statement: values.statement,
      kind: values.kind,
      level: START_LEVEL,
      level_reason: REASONS.marked,
      rule_version: MANUAL,
      life_cycle: "active",
      verdict: "confirmed",
      first_seen_on: values.day,
      last_seen_on: values.day,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  await setLevel(tx, memory, START_LEVEL, REASONS.marked, {}, true);
  return memory;
}

/** "Remember this": a core memory made from a passage, never without one. */
export async function createMemory(body: CreateMemoryRequest): Promise<CoreMemoryDetail> {
  const id = await db()
    .transaction()
    .execute(async (tx) => {
      const statement = statementOf(body.statement);
      const moment = await momentFor(body.moment_id, tx);
      const quote = quoteFrom(moment, body.quote);
      const memory = await insertMemory(tx, { statement, kind: body.kind, day: moment.occurred_on });
      await addPassage(tx, memory.id, moment, quote, noteOf(body.note));
      return memory.id;
    });
  return memoryDetail(id);
}

export async function addEvidence(id: number, body: AddEvidenceRequest): Promise<{ detail: CoreMemoryDetail; added: boolean }> {
  const added = await db()
    .transaction()
    .execute(async (tx) => {
      const memory = await lock(id, tx);
      const moment = await momentFor(body.moment_id, tx);
      const quote = quoteFrom(moment, body.quote);
      const fresh = await addPassage(tx, memory.id, moment, quote, noteOf(body.note), body.stance);
      if (fresh) await refreshSeen(memory.id, tx);
      return fresh;
    });
  return { detail: await memoryDetail(id), added };
}

async function archiveIn(tx: Db, memory: MemoryRow, reason: string): Promise<void> {
  if (memory.life_cycle === "archived") return;
  await setLevel(tx, memory, 0, reason, { life_cycle: "archived" });
}

/** Back to the level it had before it was archived. */
async function restoreIn(tx: Db, memory: MemoryRow, reason: string): Promise<void> {
  if (memory.life_cycle !== "archived") return;
  const before = await tx.selectFrom("level_changes").select("old_level").where("core_memory_id", "=", memory.id).where("new_level", "=", 0).orderBy("id", "desc").executeTakeFirst();
  const level = before?.old_level != null && before.old_level > 0 ? asLevel(before.old_level)! : START_LEVEL;
  await setLevel(tx, { ...memory, level: 0 }, level, reason, { life_cycle: "active" });
}

export async function updateMemory(id: number, body: UpdateMemoryRequest): Promise<CoreMemoryDetail> {
  await db()
    .transaction()
    .execute(async (tx) => {
      let memory = await lock(id, tx);
      const changes: { statement?: string; kind?: string } = {};
      if (body.statement !== undefined) changes.statement = statementOf(body.statement);
      if (body.kind !== undefined) changes.kind = body.kind;
      if (Object.keys(changes).length > 0) await tx.updateTable("core_memories").set({ ...changes, updated_at: new Date() }).where("id", "=", id).execute();

      if (body.archived === true) await archiveIn(tx, memory, REASONS.archived);
      if (body.archived === false) await restoreIn(tx, memory, REASONS.restored);

      if (body.level !== undefined) {
        memory = await lock(id, tx);
        if (memory.life_cycle === "archived") throw invalid("Bring it back before setting its level.");
        if (memory.level !== body.level) await setLevel(tx, memory, body.level, REASONS.set);
      }
    });
  return memoryDetail(id);
}

async function evidenceRow(memoryId: number, evidenceId: number, tx: Db) {
  const row = Number.isSafeInteger(evidenceId) ? await tx.selectFrom("evidence").selectAll().where("id", "=", evidenceId).where("core_memory_id", "=", memoryId).executeTakeFirst() : undefined;
  if (!row) throw notFound();
  return row;
}

export async function updateEvidence(id: number, evidenceId: number, note: string | null): Promise<CoreMemoryDetail> {
  await db()
    .transaction()
    .execute(async (tx) => {
      await lock(id, tx);
      await evidenceRow(id, evidenceId, tx);
      await tx.updateTable("evidence").set({ note: noteOf(note), updated_at: new Date() }).where("id", "=", evidenceId).execute();
    });
  return memoryDetail(id);
}

/** The one thing that is ever deleted: a single passage you take away. Never the last. */
export async function removeEvidence(id: number, evidenceId: number): Promise<CoreMemoryDetail> {
  await db()
    .transaction()
    .execute(async (tx) => {
      await lock(id, tx);
      await evidenceRow(id, evidenceId, tx);
      const left = await tx.selectFrom("evidence").select((eb) => eb.fn.countAll<string>().as("count")).where("core_memory_id", "=", id).executeTakeFirstOrThrow();
      if (Number(left.count) <= 1) throw new HttpError(409, "last_evidence", "A core memory needs at least one passage. Add another before removing this one, or archive the memory.");
      await tx.deleteFrom("evidence").where("id", "=", evidenceId).execute();
      await refreshSeen(id, tx);
    });
  return memoryDetail(id);
}

// --- goals from the inbox ---------------------------------------------------------------

/**
 * Accepting a goal keeps it as a core memory like one you mark yourself:
 * Active, marked by you, standing on the passage it came from. Accepting it
 * again after a reopen brings the same one back rather than making a second.
 */
export async function rememberGoal(
  tx: Db,
  goal: { core_memory_id: number | null; moment_id: number | null; entry_id: number | null; quote: string | null },
  statement: string,
): Promise<number> {
  const day = goal.entry_id !== null ? ((await tx.selectFrom("entries").select("occurred_on").where("id", "=", goal.entry_id).executeTakeFirst())?.occurred_on ?? null) : null;
  const earlier = goal.core_memory_id !== null ? await tx.selectFrom("core_memories").selectAll().where("id", "=", goal.core_memory_id).forUpdate().executeTakeFirst() : undefined;

  let memory: MemoryRow;
  if (earlier) {
    memory = earlier;
    await tx.updateTable("core_memories").set({ statement, updated_at: new Date() }).where("id", "=", memory.id).execute();
    await restoreIn(tx, memory, REASONS.goalAccepted);
  } else {
    memory = await insertMemory(tx, { statement, kind: "goal", day });
  }
  // No belief without evidence: the goal points at the passage it came from.
  if (goal.moment_id !== null) {
    await addPassage(tx, memory.id, { id: goal.moment_id }, goal.quote ?? statement, "You accepted this as a goal.");
    await refreshSeen(memory.id, tx);
  }
  return memory.id;
}

/** Reopening the goal in the inbox puts its core memory aside, as archiving does. */
export async function archiveGoal(tx: Db, memoryId: number): Promise<void> {
  const memory = await tx.selectFrom("core_memories").selectAll().where("id", "=", memoryId).forUpdate().executeTakeFirst();
  if (memory) await archiveIn(tx, memory, REASONS.goalReopened);
}
