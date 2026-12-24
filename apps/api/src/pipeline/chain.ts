import type { EntryAiMode, PassName } from "@second-self/shared";
import { randomUUID } from "node:crypto";
import { TransientError } from "../ai";
import { db, json, lockPool } from "../db";
import type { PipelineOwed } from "../db/schema";

// Only one chain of jobs works on an entry at a time, and the newest wins.
//
// Two things keep chains apart:
//
// - Each request to process an entry gives it a new chain id. A job carries the
//   id of the chain it belongs to and, before it does anything, checks that it
//   is still the entry's chain; if not, it stops quietly and queues nothing.
//   A newer chain takes over any passes the older one was asked to redo and had
//   not finished, so a retry never drops what a date change asked for.
//
// - Each job holds a per-entry Postgres advisory lock for as long as it works.
//   A job of the newer chain waits for an older job already mid-pass (a long
//   model call) to finish, then reads what that job wrote. So no two passes
//   ever work on one entry at once, an older chain never writes after a newer
//   one has started its work, and the newer chain always sees the newest data.
//   The lock lives on a connection of its own and goes if the process dies.

/** The advisory lock space for entries (the two-number form, apart from the migrator's lock). */
const LOCK_CLASS = 4_210;
/** How often a job waiting for the entry's lock tries again. */
const LOCK_POLL_MS = 100;

/**
 * Starts a new chain for the entry, carrying forward what an unfinished one
 * still owed. `queueFirst` queues the chain's first job before the new chain
 * is committed: if it cannot, nothing changes on the entry, so an entry never
 * holds a chain that has no job.
 *
 * The entry's `ai_mode` is read in the same transaction (and set first, when
 * the request asks for it), so a chain always runs in the mode its entry had
 * when it became the entry's chain.
 */
export async function startChain(
  entryId: number,
  request: { force: PassName[]; versions: Partial<Record<PassName, number>>; mode?: "quiet" },
  queueFirst: (chain: string, owed: PipelineOwed, mode: EntryAiMode) => Promise<void>,
): Promise<{ chain: string; owed: PipelineOwed }> {
  const chain = randomUUID();
  const owed = await db()
    .transaction()
    .execute(async (tx) => {
      const row = await tx.selectFrom("entries").select(["pipeline_chain", "pipeline_owed", "ai_mode"]).where("id", "=", entryId).forUpdate().executeTakeFirstOrThrow();
      const mode = request.mode ?? row.ai_mode;
      const before: PipelineOwed | null = row.pipeline_chain ? row.pipeline_owed : null;
      const owed: PipelineOwed = {
        force: [...new Set([...(before?.force ?? []), ...request.force])],
        versions: { ...before?.versions, ...request.versions } as Record<string, number>,
      };
      await tx.updateTable("entries").set({ pipeline_chain: chain, pipeline_owed: json(owed), pipeline_step: 0, ai_mode: mode }).where("id", "=", entryId).execute();
      // A job sent here may be picked up before this commit; it waits on this row for it (see chainState).
      await queueFirst(chain, owed, mode);
      return owed;
    });
  return { chain, owed };
}

/**
 * The entry's current chain: its id, what it owes, and how many of its steps
 * are done. Read with a row lock, so a job picked up while startChain is still
 * open waits for its commit rather than reading the chain before it. The lock
 * goes as the read ends, and startChain never waits for the entry's advisory
 * lock, so the two cannot deadlock.
 */
export async function chainState(entryId: number): Promise<{ chain: string | null; owed: PipelineOwed | null; step: number } | null> {
  const row = await db().selectFrom("entries").select(["pipeline_chain", "pipeline_owed", "pipeline_step"]).where("id", "=", entryId).forShare().executeTakeFirst();
  return row ? { chain: row.pipeline_chain, owed: row.pipeline_owed, step: row.pipeline_step } : null;
}

/**
 * Marks a step of the chain done, and drops from what it owes each forced
 * pass now finished, so a later retry does not pay for it again. Only while
 * the chain is still the entry's. `carried` is what the next job is told, kept
 * here too in case that job never reaches the queue.
 */
export async function advanceChain(entryId: number, chain: string, step: number, owed: PipelineOwed | null, finished: PassName[], carried: PipelineOwed["carried"]): Promise<void> {
  const left: PipelineOwed | null = owed ? { ...owed, force: owed.force.filter((pass) => !finished.includes(pass as PassName)), carried } : null;
  await db()
    .updateTable("entries")
    .set({ pipeline_step: step + 1, pipeline_owed: left ? json(left) : null })
    .where("id", "=", entryId)
    .where("pipeline_chain", "=", chain)
    .execute();
}

/**
 * The connection holding the entry's lock was lost mid-pass (a database
 * restart, a dropped link), and with it the lock. The work was told to stop;
 * the queue tries the job again under a fresh lock.
 */
export class LockLost extends TransientError {
  constructor() {
    super("The connection holding the entry's lock was lost; the job will be tried again.");
  }
}

/**
 * Runs `work` holding the entry's lock, waiting for it if another job has it.
 * `work` gets a signal that aborts when the job's own signal does, or when the
 * lock's connection is lost: work that goes on after that would be unlocked.
 */
export async function withEntryLock<T>(entryId: number, signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  for (;;) {
    if (signal?.aborted) throw new Error("The job was stopped while waiting for its entry");
    const client = await lockPool().connect();
    // A checked-out client with no listener would take the whole process down on a lost connection.
    const lost = new AbortController();
    const onError = (error: Error) => lost.abort(error);
    client.on("error", onError);
    let held = false;
    try {
      held = (await client.query<{ held: boolean }>("SELECT pg_try_advisory_lock($1::int, $2::int) AS held", [LOCK_CLASS, entryId])).rows[0]!.held;
      if (held) {
        const result = await work(signal ? AbortSignal.any([signal, lost.signal]) : lost.signal);
        if (lost.signal.aborted) throw new LockLost();
        return result;
      }
    } catch (error) {
      if (lost.signal.aborted && !(error instanceof LockLost)) throw new LockLost();
      throw error;
    } finally {
      let healthy = !lost.signal.aborted;
      if (held && healthy) {
        // If the unlock itself fails, drop the connection: closing it releases the lock.
        healthy = await client.query("SELECT pg_advisory_unlock($1::int, $2::int)", [LOCK_CLASS, entryId]).then(
          () => true,
          () => false,
        );
      }
      client.off("error", onError);
      client.release(!healthy);
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
}
