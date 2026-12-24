import { describe, expect, test } from "vitest";
import { ai } from "../src/ai";
import { db, getPool } from "../src/db";
import { enqueueProcessing, setQueue } from "../src/pipeline";
import { RETRY_LIMIT } from "../src/pipeline/queue";
import { LockLost, withEntryLock } from "../src/pipeline/chain";
import { item } from "./support/fake-extraction";
import { GatedLlm, until, wait } from "./support/gated";
import { reload, textEntry } from "./support/helpers";
import { queue } from "./support/setup";

// The per-entry lock lives on a connection of its own. If that connection is
// lost mid-pass (a database restart, a dropped link), the process carries on,
// the work is told to stop, and the job is tried again under a fresh lock.

/** The server process holding the entry's lock, as Postgres sees it. */
async function lockHolder(entryId: number): Promise<number | null> {
  const { rows } = await getPool().query("SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND classid = 4210 AND objid = $1 AND granted", [entryId]);
  return rows[0]?.pid ?? null;
}

describe("losing the lock's connection", () => {
  test("the process survives, the attempt ends as lost, and the job is retried", async () => {
    const llm = new GatedLlm({ extraction: () => ({ extractions: [{ moment: 1, mentions: [], items: [item("intention", "email the landlord", "email the landlord")] }] }) });
    const entry = await textEntry("I should email the landlord about the heating.");

    await ai.with({ llm }, async () => {
      await enqueueProcessing(entry.id, { trigger: "upload" });
      const running = queue.drain();
      expect(await until(() => llm.waiting === 1)).toBe(true);

      const pid = await lockHolder(entry.id);
      expect(pid).not.toBeNull();
      await getPool().query("SELECT pg_terminate_backend($1)", [pid]);
      await wait(200);

      llm.release();
      await running;
      expect(queue.errors.map((error) => error.constructor.name)).toEqual(["LockLost"]);
      expect(queue.ran.join(",")).toBe("pipeline.normalize,pipeline.segment,pipeline.extract"); // nothing queued past the lost step
      expect(queue.retrying).toHaveLength(1);

      await queue.drain({ retry: true });
    });

    expect((await reload(entry)).status).toBe("ready");
    const items = await db().selectFrom("extracted_items").select("text").where("entry_id", "=", entry.id).where("active", "=", true).execute();
    expect(items.map((row) => row.text)).toEqual(["email the landlord"]);
  });

  test("work running under the lock is told to stop the moment the lock's connection goes", async () => {
    let seen: boolean | null = null;
    const attempt = withEntryLock(4242, undefined, async (signal) => {
      await getPool().query("SELECT pg_terminate_backend($1)", [await lockHolder(4242)]);
      await until(() => signal.aborted);
      seen = signal.aborted;
      return "finished";
    });
    await expect(attempt).rejects.toBeInstanceOf(LockLost);
    expect(seen).toBe(true);
    // The next job takes the lock afresh.
    expect(await withEntryLock(4242, undefined, async () => "again")).toBe("again");
  });
});

describe("an entry never stays processing for good", () => {
  test("a job that gives up waiting for the entry's lock on its last attempt leaves the entry failed, not processing", async () => {
    const entry = await textEntry("A quiet day.");
    await enqueueProcessing(entry.id, { trigger: "upload" });
    await db().updateTable("entries").set({ status: "processing" }).where("id", "=", entry.id).execute();
    const job = queue.ready.shift()!;
    queue.ready.push({ ...job, attempt: RETRY_LIMIT });

    // Someone else holds the entry's lock the whole time.
    const holder = await getPool().connect();
    try {
      await holder.query("SELECT pg_advisory_lock(4210, $1)", [entry.id]);
      const running = queue.drain();
      expect(await until(() => queue.stoppers.length === 1)).toBe(true);
      await wait(150);
      queue.stoppers[0]!.abort(); // the queue gives up on the attempt
      await running;
    } finally {
      await holder.query("SELECT pg_advisory_unlock(4210, $1)", [entry.id]);
      holder.release();
    }
    const after = await reload(entry);
    expect([after.status, after.status_detail]).toEqual(["failed", "Processing stopped unexpectedly. Try again."]);
  });

  test("when the first job cannot be queued, no chain is left on the entry without a job, and the entry says so", async () => {
    const entry = await textEntry("A quiet day.");
    await db().updateTable("entries").set({ status: "processing" }).where("id", "=", entry.id).execute();
    const broken = { send: async () => { throw new Error("the queue is down"); }, work: async () => undefined, liveEntries: async () => new Set<number>(), stop: async () => undefined };
    setQueue(broken);
    try {
      await expect(enqueueProcessing(entry.id, { trigger: "upload", force: ["extract"] })).rejects.toThrow();
    } finally {
      setQueue(queue);
    }
    const after = await reload(entry);
    expect([after.pipeline_chain, after.pipeline_owed]).toEqual([null, null]);
    expect([after.status, after.status_detail]).toEqual(["failed", "Processing could not start. Try again."]);
  });
});
