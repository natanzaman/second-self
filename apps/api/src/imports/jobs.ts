import { db } from "../db";
import { withEntryLock } from "../pipeline/chain";
import type { JobHandler, JobMeta } from "../pipeline/queue";
import { NotOurs, isDiskFull, save } from "./save";
import { scan } from "./scan";
import { BEAT_MS, IMPORT_JOBS, SAVE_STOPPED, SCAN_STOPPED, errorName, failImport, type ImportRow } from "./store";
import { ImportError } from "./types";

// The two jobs of an import. An ImportError is a sentence for the owner and ends
// the job at once. Anything else is tried again by the queue, and when that runs
// out the import says so and can be asked for again. Neither the log nor the
// queue, which keeps a failed job's error, is given a message: it can quote text.

/** No entry has this id, so its lock is free to mean "an import is at work": one at a time, in any process. */
const IMPORTS_LOCK = 0;

const DISK_FULL = "The server's disk is full, so the zip could not be looked through. Make room, then try again.";

export function importHandlers(): Record<string, JobHandler> {
  return {
    [IMPORT_JOBS.scan]: guarded("scanning", SCAN_STOPPED, scan),
    [IMPORT_JOBS.save]: guarded("saving", SAVE_STOPPED, save),
  };
}

function guarded(status: "scanning" | "saving", stopped: string, work: (row: ImportRow, signal: AbortSignal) => Promise<void>): JobHandler {
  const run = ({ importId }: { importId: number }, meta: JobMeta) =>
    withEntryLock(IMPORTS_LOCK, meta.signal, async (signal) => {
      // Waits for the commit of the request that queued this.
      const row = await db().selectFrom("imports").selectAll().where("id", "=", importId).forShare().executeTakeFirst();
      if (row?.status !== status) return;
      const beat = async () => void (await db().updateTable("imports").set({ updated_at: new Date() }).where("id", "=", importId).where("status", "=", status).execute());
      await beat();
      const timer = setInterval(() => void beat().catch(() => undefined), BEAT_MS);
      try {
        await work(row, signal);
      } catch (error) {
        // Told to stop: the retry takes over.
        if (signal.aborted) throw error;
        if (error instanceof NotOurs) return;
        const sentence = error instanceof ImportError ? error.message : isDiskFull(error) ? DISK_FULL : null;
        if (!sentence) throw error;
        await failImport(importId, status, sentence);
      } finally {
        clearInterval(timer);
      }
    });

  return async (payload: { importId: number }, meta: JobMeta) => {
    try {
      await run(payload, meta);
    } catch (error) {
      console.error(`import ${payload.importId}: ${status} broke off: ${errorName(error)}`);
      if (!meta.lastAttempt) throw new Error(`The import job broke off: ${errorName(error)}`);
      await failImport(payload.importId, status, stopped);
    }
  };
}
