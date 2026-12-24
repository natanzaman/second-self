import type { ImportReadState, JournalImport } from "@second-self/shared";
import { sql, type Selectable } from "kysely";
import { AiError, TransientError, ai } from "../ai";
import { currentMeter, meterSpent, type Meter } from "../ai/metering";
import { db, json, type Db } from "../db";
import type { Database } from "../db/schema";
import { HttpError, invalid, notFound } from "../errors";
import { fetchRulebook, param } from "../domain/rulebooks";
import { enqueueProcessing, getQueue, onChainSettled } from "../pipeline";
import { BudgetReached, budgetStop } from "../pipeline/budget";
import { withEntryLock } from "../pipeline/chain";
import { summarise } from "../pipeline/connect";
import { setPaidCallGate } from "../pipeline/pass";
import { readInFull } from "../pipeline/propose";
import type { JobHandler, JobMeta } from "../pipeline/queue";
import { estimateEntries, monthLeftUsd, unreadEntries } from "./estimate";

// Reading an import's entries with AI, on request and up to a dollar limit.
//
// `imports.feed` keeps at most three entries under way. It locks the import's
// row, settles the items whose chains have ended, claims the next ones (newest
// first) with what each is expected to cost, commits, and only then starts
// their chains. It runs again each time a chain settles, and every 15 minutes
// in case a process died in between (feedAll). So any number of feeds at once
// claim an entry once, and a claim whose chain never started is started later.
//
// Two things hold the limit. The feed starts an entry only when what is spent
// and expected fits under it; and the paid-call gate, asked before every single
// call, stops one that would start at or past it. An entry stopped half-way
// goes back to waiting and keeps what was done.
//
// A stop (the limit reached mid-entry, the month's budget, a price that is not
// known) is written to read_detail while the state is still "reading": nothing
// more is claimed, and once nothing is under way the import is paused with it.
//
// What is spent is what the runs this module started cost since the latest
// request. Those carry the trigger "upload"; an edit of yours has another
// (correction, addition, rerun), so it is not held against the limit. "Try
// again" on one entry also says "upload": one that was stopped or could not
// be read is held to the same limit when tried again. What a retry finished is
// not done over by a later request: each pass skips work that exists.
//
// When all are read, `imports.sheets` writes the summary sheet of each person
// and thing they mention, once, under the same limit.

export const FEED_JOB = "imports.feed";
export const SHEETS_JOB = "imports.sheets";
const AT_ONCE = 3;
/** A claim this fresh may be another feed about to start its chain: it is left to it. */
const CLAIM_GRACE_MS = 60_000;
/** A sheets job hands over to a new one after this long, well inside its expiry. */
const SHEETS_TURN_MS = 20 * 60_000;

type ImportRow = Selectable<Database["imports"]>;

const cents = (usd: number, round: (value: number) => number = Math.round) => `$${Number.isInteger(usd) ? usd : (round(usd * 100 + (round === Math.floor ? 1e-6 : 0)) / 100).toFixed(2)}`;
const limitReached = (limit: number) => `Paused: the limit of ${cents(limit)} for reading these entries is reached.`;
const UNPRICED = "Paused: a model answered without a known price, so the limit can't be kept.";
/** Why a reading is paused when its import was undone. Bringing the entries back replaces it. */
export const UNDONE = "This import was undone.";
/** As the import says it: its state already says "paused". */
const asDetail = (reason: string) => {
  const said = reason.replace(/^Paused: /, "");
  return said.charAt(0).toUpperCase() + said.slice(1);
};

const send = (name: string, importId: number) => getQueue().send(name, { importId }, { background: true });

// --- what has been spent -----------------------------------------------------------------

/** The meters of this process's runs that count toward an import's limit: their cost reaches the database only when they end. */
const meters = new Map<number, { importId: number; meter: Meter }>();
/** Imports for which a run ended here having made a call of unknown price that its record may not show. */
const unpricedHere = new Set<number>();

/** What the latest request to read has spent, running passes included, and whether any call's price was unknown. */
async function spending(row: Pick<ImportRow, "id" | "read_started_at">, conn: Db = db()): Promise<{ usd: number; unpriced: boolean }> {
  if (!row.read_started_at) return { usd: 0, unpriced: false };
  // Held before the question is asked: one that ends meanwhile is counted here or there, never lost.
  const held = [...meters].filter(([, one]) => one.importId === row.id);
  const { rows } = await sql<{ usd: string; unpriced: boolean; running: number[] }>`
    SELECT coalesce(sum(cost_usd) FILTER (WHERE finished_at > ${row.read_started_at}), 0) AS usd,
           coalesce(bool_or((model IS NOT NULL AND cost_usd IS NULL) OR usage ? 'unpriced_calls') FILTER (WHERE finished_at > ${row.read_started_at}), false) AS unpriced,
           coalesce(array_agg(id) FILTER (WHERE status = 'running'), '{}') AS running
    FROM pipeline_runs
    WHERE trigger = 'upload' AND (status = 'running' OR finished_at > ${row.read_started_at})
      AND entry_id IN (SELECT entry_id FROM import_items WHERE import_id = ${row.id} AND status = 'saved' AND read_status IS NOT NULL)
  `.execute(conn);
  const found = rows[0]!;
  const running = new Set(found.running.map(Number));
  let usd = Number(found.usd);
  for (const [runId, { meter }] of held) {
    if (meter.costs.includes(null)) unpricedHere.add(row.id);
    if (running.has(runId)) usd += meterSpent(meter);
    else meters.delete(runId);
  }
  return { usd: Math.round(usd * 1e6) / 1e6, unpriced: found.unpriced || unpricedHere.has(row.id) };
}

/** Asked before each paid call. Only an entry being read, one of the request that is tried again, or one whose sheets are being written, answers to a limit. */
async function gate(entryId: number, run: { id: number; trigger: string }): Promise<void> {
  const row = await db()
    .selectFrom("import_items")
    .innerJoin("imports", "imports.id", "import_items.import_id")
    .select(["imports.id", "imports.read_started_at", "imports.read_limit_usd"])
    .where("import_items.entry_id", "=", entryId)
    .where("import_items.status", "=", "saved")
    .where("imports.read_limit_usd", "is not", null)
    .where((eb) =>
      eb.or([
        eb("import_items.read_status", "=", "reading"),
        eb.and([eb.val(run.trigger === "upload"), eb.or([eb("import_items.read_status", "in", ["waiting", "failed"]), eb.and([eb("import_items.read_status", "=", "read"), eb("imports.read_state", "=", "reading")])])]),
      ]),
    )
    .executeTakeFirst();
  if (!row) return;
  const meter = currentMeter();
  if (meter && run.trigger === "upload") meters.set(run.id, { importId: row.id, meter });
  const { usd, unpriced } = await spending(row);
  if (unpriced) throw new BudgetReached(UNPRICED);
  if (usd >= Number(row.read_limit_usd)) throw new BudgetReached(limitReached(Number(row.read_limit_usd)));
}

// --- the feed -----------------------------------------------------------------------------

const lockImport = (importId: number, tx: Db) => tx.selectFrom("imports").selectAll().where("id", "=", importId).forUpdate().executeTakeFirst();

/** Why the budget stopped an entry's latest reading, or null when something else ended it. */
async function stopOf(entry: { id: number; status_detail: string | null }, since: Date, conn: Db): Promise<string | null> {
  if (entry.status_detail?.startsWith("Paused: ")) return entry.status_detail;
  // An input that could not be read is what the entry says first; its runs say the rest.
  const { rows } = await sql<{ why: string }>`
    SELECT coalesce(output->>'fallback_reason', regexp_replace(error, '^BudgetReached: ', '')) AS why FROM pipeline_runs
    WHERE entry_id = ${entry.id} AND finished_at > ${since} AND (error LIKE 'BudgetReached: %' OR output->>'for_budget' = 'true')
    ORDER BY id DESC LIMIT 1
  `.execute(conn);
  return rows[0]?.why ?? null;
}

/**
 * Settles each item under way whose chain has ended, by what became of it.
 * `restart` are those claimed by a process that died before starting the
 * chain; `stopped` says why one was stopped short, if one was.
 */
async function reconcile(row: ImportRow, tx: Db): Promise<{ underWay: number[]; restart: number[]; stopped: string | null }> {
  const items = await tx
    .selectFrom("import_items")
    .innerJoin("entries", "entries.id", "import_items.entry_id")
    .select(["import_items.id as item_id", "import_items.read_estimate_usd", "entries.id", "entries.status", "entries.status_detail", "entries.ai_mode", "entries.updated_at"])
    .where("import_items.import_id", "=", row.id)
    .where("import_items.read_status", "=", "reading")
    .execute();
  const live = items.length > 0 ? await getQueue().liveEntries(items.map((item) => item.id)) : new Set<number>();
  const underWay: number[] = [];
  const restart: number[] = [];
  let stopped: string | null = null;

  for (const item of items) {
    // Starting the chain is what makes an entry quiet, and its first step what takes it out of "saved".
    const notStarted = item.ai_mode === "off" || (item.status === "saved" && !live.has(item.id));
    if (notStarted && Date.now() - item.updated_at.getTime() > CLAIM_GRACE_MS) restart.push(item.id);
    if (item.ai_mode === "off" || item.status === "saved" || item.status === "processing") {
      underWay.push(Number(item.read_estimate_usd ?? 0));
      continue;
    }
    const why = item.status === "failed" ? await stopOf(item, row.read_started_at!, tx) : null;
    stopped ??= why;
    const nothingInIt = item.status === "ready" && !(await tx.selectFrom("moments").select("id").where("entry_id", "=", item.id).where("active", "=", true).limit(1).executeTakeFirst());
    const read_status = why ? "waiting" : nothingInIt || (await readInFull(item.id)) ? "read" : "failed";
    await tx.updateTable("import_items").set({ read_status }).where("id", "=", item.item_id).execute();
  }
  return { underWay, restart, stopped };
}

export async function feed(importId: number): Promise<void> {
  // Asked outside the transaction: neither needs the import to stand still.
  const month = await budgetStop();
  const canSummarise = ai.available("llm", { use: "summary" });

  const next = await db()
    .transaction()
    .execute(async (tx): Promise<{ start: number[]; sheets?: boolean }> => {
      const row = await lockImport(importId, tx);
      if (!row?.read_state) return { start: [] };
      const { underWay, restart, stopped } = await reconcile(row, tx);

      if (row.undone_at) {
        // Nothing of an undone import is started, also what was claimed and never was.
        if (restart.length > 0) {
          await tx.updateTable("import_items").set({ read_status: "waiting" }).where("import_id", "=", importId).where("entry_id", "in", restart).execute();
          await tx.updateTable("entries").set({ status: "ready", updated_at: new Date() }).where("id", "in", restart).where("status", "=", "saved").execute();
        }
        if (row.read_state === "reading") await setState(importId, "paused", row.read_detail ?? UNDONE, tx);
        return { start: [] };
      }
      if (row.read_state !== "reading") {
        if (row.read_state === "paused") await stop(importId, row.read_detail ?? "", tx);
        return { start: restart };
      }

      const pause = async (reason: string) => {
        // Said at once, so nothing more is claimed; paused when the last one under way has ended.
        if (underWay.length > 0) await setState(importId, "reading", asDetail(reason), tx);
        else await stop(importId, asDetail(reason), tx);
        return { start: restart };
      };
      const spent = await spending(row, tx);
      if (row.read_detail) return pause(row.read_detail);
      if (stopped) return pause(stopped);
      if (spent.unpriced) return pause(UNPRICED);

      // One you archived meanwhile is no longer asked for.
      await sql`UPDATE import_items SET read_status = NULL FROM entries WHERE entries.id = entry_id AND import_id = ${importId} AND read_status = 'waiting' AND archived_at IS NOT NULL`.execute(tx);
      const waiting = await tx
        .selectFrom("import_items")
        .innerJoin("entries", "entries.id", "import_items.entry_id")
        .select(["import_items.id as item_id", "entries.id"])
        .where("import_items.import_id", "=", importId)
        .where("import_items.status", "=", "saved")
        .where("import_items.read_status", "=", "waiting")
        .where("entries.ai_mode", "in", ["off", "quiet"])
        .orderBy("entries.occurred_on", "desc")
        .orderBy("entries.id", "desc")
        .limit(AT_ONCE)
        .execute();

      if (waiting.length === 0) {
        if (underWay.length > 0) return { start: restart };
        const read = await tx.selectFrom("import_items").select("id").where("import_id", "=", importId).where("read_status", "=", "read").limit(1).executeTakeFirst();
        if (read && canSummarise) return { start: [], sheets: true };
        await setState(importId, "done", null, tx);
        return { start: [] };
      }
      if (underWay.length >= AT_ONCE) return { start: restart };
      if (month) return pause(month);

      const claiming = waiting.slice(0, AT_ONCE - underWay.length);
      const { usd, reason } = await estimateEntries(claiming.map((item) => item.id), tx);
      if (reason) return pause(reason);
      const limit = Number(row.read_limit_usd);
      let expected = spent.usd + underWay.reduce((sum, estimate) => sum + estimate, 0);
      const claimed: number[] = [];
      for (const item of claiming) {
        const estimate = usd.get(item.id)!;
        if (expected + estimate > limit + 1e-9) break; // it may fit once those under way have cost less than expected
        expected += estimate;
        await tx.updateTable("import_items").set({ read_status: "reading", read_estimate_usd: estimate }).where("id", "=", item.item_id).execute();
        await tx.updateTable("entries").set({ status: "saved", status_detail: null, updated_at: new Date() }).where("id", "=", item.id).execute();
        claimed.push(item.id);
      }
      if (claimed.length === 0 && underWay.length === 0) {
        return pause(`Paused: the next entry may cost about ${cents(usd.get(claiming[0]!.id)!, (value) => Math.max(1, Math.ceil(value)))}, more than is left of the ${cents(limit)} limit.`);
      }
      return { start: [...restart, ...claimed] };
    });

  if (next.sheets) await send(SHEETS_JOB, importId);
  for (const [index, entryId] of next.start.entries()) {
    try {
      await enqueueProcessing(entryId, { mode: "quiet", background: true });
    } catch (error) {
      // The queue took nothing: these wait again, and this job is tried again.
      await db().updateTable("import_items").set({ read_status: "waiting" }).where("import_id", "=", importId).where("entry_id", "in", next.start.slice(index)).where("read_status", "=", "reading").execute();
      throw error;
    }
  }
}

async function setState(importId: number, read_state: ImportReadState, read_detail: string | null, conn: Db): Promise<void> {
  await conn.updateTable("imports").set({ read_state, read_detail, updated_at: new Date() }).where("id", "=", importId).execute();
}

const SHEETS_LEFT = "Some summaries of the people and things in them weren't written. Each is written the next time it comes up in an entry.";

/**
 * Pauses an import, unless every entry is read already: then only summary
 * sheets are left, nothing could be asked for again, and it is done without them.
 */
async function stop(importId: number, detail: string, tx: Db): Promise<void> {
  const row = await lockImport(importId, tx);
  if (row?.read_state !== "reading" && row?.read_state !== "paused") return;
  const open = await tx.selectFrom("import_items").select("id").where("import_id", "=", importId).where("read_status", "in", ["waiting", "reading"]).limit(1).executeTakeFirst();
  if (open) await setState(importId, "paused", detail, tx);
  else await setState(importId, "done", SHEETS_LEFT, tx);
}

/** Feeds every import that is being read or has an entry under way: what a lost job or a restart left standing carries on. */
export async function feedAll(): Promise<void> {
  const { rows } = await sql<{ id: number }>`
    SELECT id FROM imports WHERE read_state = 'reading' OR (read_state IS NOT NULL AND EXISTS (SELECT 1 FROM import_items WHERE import_id = imports.id AND read_status = 'reading'))
  `.execute(db());
  for (const { id } of rows) await send(FEED_JOB, id);
}

// --- the sheets ----------------------------------------------------------------------------

/**
 * Writes the sheet of each person and thing the read entries mention. Each is
 * asked about once for each request to read, so one the model leaves out is not
 * asked for again and again: an entry is skipped when all it mentions has been
 * asked about, and takes at most one call for each full page of its entities.
 */
async function sheets(importId: number, meta: JobMeta): Promise<void> {
  // One job at a time for an import. Entry locks are positive numbers, so this one meets none of them.
  const turn = new AbortController();
  const timer = setTimeout(() => turn.abort(), 500);
  const signal = meta.signal ? AbortSignal.any([meta.signal, turn.signal]) : turn.signal;
  try {
    await withEntryLock(-importId, signal, async (held) => {
      clearTimeout(timer);
      await writeSheets(importId, held, Date.now() + SHEETS_TURN_MS);
    });
  } catch (error) {
    if (turn.signal.aborted) return; // another job is at it
    if (error instanceof BudgetReached || (error instanceof TransientError && meta.lastAttempt)) return db().transaction().execute((tx) => stop(importId, asDetail(error.message), tx));
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** The import, while its sheets may be written: being read, not told to stop, and every entry done. */
async function readyForSheets(importId: number, conn: Db): Promise<ImportRow | null> {
  const row = await conn.selectFrom("imports").selectAll().where("id", "=", importId).executeTakeFirst();
  if (!row || row.read_state !== "reading" || row.read_detail || row.undone_at) return null;
  const open = await conn.selectFrom("import_items").select("id").where("import_id", "=", importId).where("read_status", "in", ["waiting", "reading"]).limit(1).executeTakeFirst();
  return open ? null : row;
}

async function writeSheets(importId: number, signal: AbortSignal, until: number): Promise<void> {
  const row = await readyForSheets(importId, db());
  if (!row) return;
  const aCall = param(await fetchRulebook("connect"), "summary_max_entities", 12);

  // The entries that mention the most come first, so the fewest calls cover everyone.
  const { rows: entries } = await sql<{ id: number; entity_ids: number[] }>`
    SELECT entries.id, array_agg(DISTINCT mentions.entity_id) AS entity_ids
    FROM import_items JOIN entries ON entries.id = import_items.entry_id
    JOIN mentions ON mentions.entry_id = entries.id AND mentions.active
    JOIN entities ON entities.id = mentions.entity_id AND entities.merged_into_id IS NULL
    WHERE import_items.import_id = ${importId} AND import_items.read_status = 'read' AND entries.archived_at IS NULL
    GROUP BY entries.id ORDER BY count(DISTINCT mentions.entity_id) DESC, entries.id
  `.execute(db());
  // Asked about since the request: not those a limit or an outage stopped, which got no answer.
  const { rows: before } = await sql<{ id: number }>`
    SELECT DISTINCT value::bigint AS id FROM pipeline_runs, jsonb_array_elements_text(input->'entity_ids')
    WHERE entry_id IN (SELECT entry_id FROM import_items WHERE import_id = ${importId} AND read_status = 'read')
      AND pass = 'connect' AND input->>'step' = 'summaries' AND trigger = 'upload' AND finished_at > ${row.read_started_at}
      AND (error IS NULL OR error !~ '^(BudgetReached|TransientError|LockLost): ')
  `.execute(db());
  const asked = new Set(before.map((one) => Number(one.id)));

  for (const entry of entries) {
    const ids = entry.entity_ids.map(Number);
    for (let call = 0; call < Math.ceil(ids.length / aCall) && !ids.every((id) => asked.has(id)); call++) {
      if (signal.aborted) throw signal.reason ?? new Error("The job was stopped");
      if (!(await readyForSheets(importId, db()))) return; // paused, undone, or asked for again
      if (Date.now() > until) return send(SHEETS_JOB, importId);
      try {
        const run = await withEntryLock(entry.id, signal, (held) => summarise(entry.id, { trigger: "upload", versions: {}, signal: held }));
        if (!run) break; // every sheet is up to date
        for (const id of (run.input as { entity_ids: number[] }).entity_ids) asked.add(id);
      } catch (error) {
        if (error instanceof BudgetReached || error instanceof TransientError || !(error instanceof AiError)) throw error;
        // The model refused these: no sheet is worth holding up the rest for.
        for (const id of ids) asked.add(id);
      }
      const { unpriced } = await spending(row);
      if (unpriced) throw new BudgetReached(UNPRICED);
    }
  }

  await db().transaction().execute(async (tx) => {
    await lockImport(importId, tx);
    if (await readyForSheets(importId, tx)) await setState(importId, "done", null, tx);
  });
}

// --- asking for it, and pausing ---------------------------------------------------------------

const conflict = (message: string) => new HttpError(409, "conflict", message);

export async function startReading(importId: number, years: number[], limitUsd: number): Promise<void> {
  const before = await db().selectFrom("imports").selectAll().where("id", "=", importId).executeTakeFirst();
  if (!before) throw notFound();
  mayStart(before);
  const left = await monthLeftUsd();
  if (left !== null && limitUsd > left) {
    throw invalid(left < 0.01 ? "Nothing is left of this month's model budget." : `Only ${cents(left, Math.floor)} is left of this month's model budget. Choose a limit within it.`);
  }
  const chosen = (await unreadEntries(importId)).filter((entry) => years.includes(entry.year));
  const { reason } = await estimateEntries(chosen.map((entry) => entry.entry_id));
  if (reason) throw invalid(reason);

  await db().transaction().execute(async (tx) => {
    const row = await lockImport(importId, tx);
    if (!row) throw notFound();
    mayStart(row);
    if (row.read_state) {
      // What ended before this request is settled by the last one's terms, and its spending stays with it.
      await reconcile(row, tx);
      await spending(row, tx);
    }
    const mine = (await unreadEntries(importId, tx)).filter((entry) => years.includes(entry.year)).map((entry) => entry.item_id);
    if (mine.length === 0) throw invalid("There is nothing left to read in those years.");
    // An estimate on a read item says it was read for the latest request (see readingOf).
    await sql`
      UPDATE import_items SET
        read_status = CASE WHEN id = ANY(${mine}) THEN 'waiting' WHEN read_status IN ('waiting', 'failed') THEN NULL ELSE read_status END,
        read_estimate_usd = CASE WHEN read_status = 'reading' THEN read_estimate_usd END
      WHERE import_id = ${importId}
    `.execute(tx);
    unpricedHere.delete(importId);
    const now = new Date();
    await tx
      .updateTable("imports")
      .set({ read_state: "reading", read_detail: null, read_years: json(years), read_limit_usd: limitUsd, read_started_at: now, updated_at: now })
      .where("id", "=", importId)
      .execute();
    // Queued before the commit, so a request that says yes always has a job; it waits on the row above.
    await send(FEED_JOB, importId);
  });
}

function mayStart(row: ImportRow): void {
  if (row.undone_at) throw conflict("This import was undone. Bring its entries back first.");
  if (row.status !== "saved") throw conflict("Its entries have to be saved first.");
  if (row.read_state === "reading") throw conflict("They are being read already. Pause first to change what is read.");
}

/** Starts no more of the import's entries. Those already under way finish, under the same limit. */
export async function pauseReading(importId: number, detail: string): Promise<void> {
  await db().transaction().execute(async (tx) => {
    const row = await lockImport(importId, tx);
    if (row?.read_state === "reading") await stop(importId, detail, tx);
  });
}

/** How far the latest request to read has got, or null when there has been none. */
export async function readingOf(importId: number): Promise<JournalImport["reading"]> {
  const row = await db().selectFrom("imports").selectAll().where("id", "=", importId).executeTakeFirst();
  if (!row?.read_state) return null;
  const { rows } = await sql<{ of: number; read: number; failed: number }>`
    SELECT count(*) FILTER (WHERE read_status <> 'read' OR read_estimate_usd IS NOT NULL) AS of,
           count(*) FILTER (WHERE read_status = 'read' AND read_estimate_usd IS NOT NULL) AS read,
           count(*) FILTER (WHERE read_status = 'failed') AS failed
    FROM import_items WHERE import_id = ${importId} AND read_status IS NOT NULL
  `.execute(db());
  return {
    state: row.read_state,
    detail: row.read_state === "reading" ? null : row.read_detail,
    ...rows[0]!,
    limit_usd: Number(row.read_limit_usd ?? 0),
    spent_usd: (await spending(row)).usd,
  };
}

// --- wiring ---------------------------------------------------------------------------------

export function readingHandlers(): Record<string, JobHandler> {
  return {
    [FEED_JOB]: async ({ importId }: { importId: number }) => feed(importId),
    [SHEETS_JOB]: async ({ importId }: { importId: number }, meta) => sheets(importId, meta),
  };
}

let stopListening: (() => void) | null = null;

/** Holds paid calls to the limit, and feeds an import each time one of its entries settles. Safe to call again. */
export function watchReading(): void {
  stopListening?.();
  meters.clear();
  unpricedHere.clear();
  setPaidCallGate(gate);
  stopListening = onChainSettled(async (entryId) => {
    const items = await db().selectFrom("import_items").select("import_id").distinct().where("entry_id", "=", entryId).where("read_status", "=", "reading").execute();
    for (const { import_id } of items) await send(FEED_JOB, import_id);
  });
}
