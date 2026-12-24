import { db } from "../db";
import { feedAll } from "../imports/reading";
import { STOPPED, getQueue } from "./index";
import { expireInSeconds } from "./queue";

// The clean-up for entries whose job is gone: a process that died between
// saving an entry and queueing it, or a job the queue gave up on with nobody
// there to say so. Such an entry is only marked failed, so "Try again" shows:
// nothing is run again here, so the clean-up can neither loop nor spend.
// Last, it feeds the imports being read with AI, which may start entries the
// owner asked for, under his limit: a restart cannot strand them.

export const STUCK_SWEEP_JOB = "pipeline.sweep";
export const STUCK_SWEEP_CRON = "7,22,37,52 * * * *";

/** An entry is looked at once nothing has touched its status for this long. */
export const STUCK_ENTRY_MS = 60 * 60_000;
/** A run still "running" after this belongs to a dead process: an hour past the longest any pass's job may take. */
export const STUCK_RUN_MS = (expireInSeconds("pipeline.normalize") + 3600) * 1000;

export async function sweepStuckEntries(now = new Date()): Promise<{ entries: number; runs: number }> {
  // The entries are read before the jobs, and marked only if their chain is
  // still the one read: a request made meanwhile is never mistaken for a loss.
  const quiet = await db()
    .selectFrom("entries")
    .select(["id", "pipeline_chain"])
    .where("status", "in", ["saved", "processing"])
    .where("updated_at", "<", new Date(now.getTime() - STUCK_ENTRY_MS))
    .execute();

  let entries = 0;
  const live = quiet.length > 0 ? await getQueue().liveEntries(quiet.map((entry) => entry.id)) : new Set<number>();
  for (const entry of quiet) {
    if (live.has(entry.id)) continue;
    const marked = await db()
      .updateTable("entries")
      .set({ status: "failed", status_detail: STOPPED, updated_at: now })
      .where("id", "=", entry.id)
      .where("status", "in", ["saved", "processing"])
      .where("updated_at", "<", new Date(now.getTime() - STUCK_ENTRY_MS))
      .where("pipeline_chain", "is not distinct from", entry.pipeline_chain)
      .executeTakeFirst();
    entries += Number(marked.numUpdatedRows);
  }

  const runs = await db()
    .updateTable("pipeline_runs")
    .set({ status: "failed", error: "The run was cut off before it finished.", finished_at: now, updated_at: now })
    .where("status", "=", "running")
    .where("started_at", "<", new Date(now.getTime() - STUCK_RUN_MS))
    .executeTakeFirst();
  await feedAll();
  return { entries, runs: Number(runs.numUpdatedRows) };
}
