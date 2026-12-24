import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { config } from "../src/config";
import { db } from "../src/db";
import { enqueueProcessing, setQueue } from "../src/pipeline";
import { PgBossQueue, expireInSeconds } from "../src/pipeline/queue";
import { STUCK_ENTRY_MS, STUCK_RUN_MS, sweepStuckEntries } from "../src/pipeline/sweep";
import { reload, textEntry } from "./support/helpers";
import { sql } from "kysely";

// The clean-up for entries whose job is gone, against the real job table.

let boss: PgBossQueue;
beforeAll(() => {
  boss = new PgBossQueue(config().databaseUrl, { concurrency: 1 });
});
afterAll(async () => {
  await sql`DELETE FROM pgboss.job WHERE name LIKE 'pipeline.%'`.execute(db());
  await boss.stop();
});

const HOUR = 3_600_000;

async function age(id: number, status: string, ms: number): Promise<void> {
  await db().updateTable("entries").set({ status, updated_at: new Date(Date.now() - ms) }).where("id", "=", id).execute();
}
async function job(id: number, state: string): Promise<void> {
  await sql`UPDATE pgboss.job SET state = ${state}::pgboss.job_state WHERE data->>'entryId' = ${String(id)}`.execute(db());
}

describe("entries stuck with no job", () => {
  test("only old entries whose job is gone are marked failed", async () => {
    setQueue(boss);
    await sql`DELETE FROM pgboss.job WHERE name LIKE 'pipeline.%'`.execute(db()).catch(() => undefined); // ids start again with each test run
    const expected: [number, string][] = [];
    const entry = async (state: string | null, status: string, ms: number, after: string) => {
      const row = await textEntry("A quiet day at home.");
      if (state) await enqueueProcessing(row.id);
      if (state && state !== "created") await job(row.id, state);
      await age(row.id, status, ms);
      expected.push([row.id, after]);
      return row;
    };
    await entry("created", "saved", 5 * HOUR, "saved"); // still waiting its turn
    await entry("active", "processing", 5 * HOUR, "processing"); // a long transcription
    await entry("retry", "processing", 5 * HOUR, "processing"); // waiting out an outage
    await entry(null, "saved", STUCK_ENTRY_MS / 2, "saved"); // too recent to say
    await entry(null, "ready", 5 * HOUR, "ready");
    const lost = await entry("failed", "processing", 5 * HOUR, "failed");
    await entry("completed", "processing", 5 * HOUR, "failed");
    await entry(null, "saved", 5 * HOUR, "failed");

    expect((await sweepStuckEntries()).entries).toBe(3);
    const rows = await db().selectFrom("entries").select(["id", "status"]).orderBy("id").execute();
    expect(rows.map((row) => [row.id, row.status])).toEqual(expected);
    const after = await reload(lost);
    expect(after.status_detail).toBe("Processing stopped unexpectedly. Try again.");
    expect(after.pipeline_owed).not.toBeNull(); // "Try again" takes over what it owed
    expect((await sweepStuckEntries()).entries).toBe(0);
  }, 30_000);

  test("a run left running by a crash is marked failed once no pass could still be at it", async () => {
    setQueue(boss);
    expect(STUCK_RUN_MS).toBeGreaterThan(expireInSeconds("pipeline.normalize") * 1000);
    const entry = await textEntry("A quiet day at home.");
    const rulebook = await db().selectFrom("rulebooks").select("id").where("pass", "=", "extract").executeTakeFirstOrThrow();
    const started = async (ms: number) =>
      (await db()
        .insertInto("pipeline_runs")
        .values({ entry_id: entry.id, rulebook_id: rulebook.id, pass: "extract", rule_version: "extract@1", trigger: "upload", status: "running", input: "{}", started_at: new Date(Date.now() - ms) })
        .returning("id")
        .executeTakeFirstOrThrow()).id;
    await started(STUCK_RUN_MS + 60_000);
    await started(2 * HOUR);
    expect((await sweepStuckEntries()).runs).toBe(1);
    const runs = await db().selectFrom("pipeline_runs").select(["status", "error"]).orderBy("id").execute();
    expect(runs).toEqual([
      { status: "failed", error: "The run was cut off before it finished." },
      { status: "running", error: null },
    ]);
  }, 30_000);
});
