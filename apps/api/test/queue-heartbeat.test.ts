import pg from "pg";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { config } from "../src/config";
import { QUEUES } from "../src/pipeline";
import { HEARTBEAT_SECONDS, PgBossQueue, expireInSeconds } from "../src/pipeline/queue";

// A worker that dies mid-job stops sending heartbeats, and pg-boss hands its
// job to a retry within minutes rather than at the job's expiry (an hour, three
// for normalize). A worker that is alive keeps its job however long it runs.

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let pool: pg.Pool;
beforeEach(() => {
  pool = new pg.Pool({ connectionString: config().databaseUrl });
});
afterEach(async () => {
  await pool.end();
});

async function stateOf(id: string): Promise<{ state: string; retry_count: number } | undefined> {
  return (await pool.query("SELECT state, retry_count FROM pgboss.job WHERE id = $1", [id])).rows[0];
}

describe("noticing a dead worker", () => {
  test("every pipeline queue asks for a heartbeat, and keeps its expiry as the outer limit", async () => {
    const boss = new PgBossQueue(config().databaseUrl, { concurrency: 1 });
    try {
      for (const name of Object.values(QUEUES)) await boss.send(name, { entryId: 0, probe: true });
      const rows = (await pool.query("SELECT name, heartbeat_seconds, expire_seconds FROM pgboss.queue WHERE name = ANY($1)", [Object.values(QUEUES)])).rows;
      expect(rows).toHaveLength(Object.values(QUEUES).length);
      for (const row of rows) expect([row.name, row.heartbeat_seconds, row.expire_seconds]).toEqual([row.name, HEARTBEAT_SECONDS, expireInSeconds(row.name)]);
      expect(HEARTBEAT_SECONDS).toBeLessThanOrEqual(120);
    } finally {
      await pool.query("DELETE FROM pgboss.job WHERE data->>'probe' = 'true'");
      await boss.stop();
    }
  });

  test("a job left active by a worker that died is retried once its heartbeat goes quiet", async () => {
    const name = "test.heartbeat-dead";
    const boss = new PgBossQueue(config().databaseUrl, { concurrency: 1, heartbeatSeconds: 10, superviseIntervalSeconds: 1 });
    try {
      await boss.send(name, { n: 1 });
      // The worker took the job and then the process died: active, and nobody touches it again.
      const { rows } = await pool.query(
        "UPDATE pgboss.job SET state = 'active', started_on = now(), heartbeat_on = now() WHERE name = $1 AND state = 'created' RETURNING id",
        [name],
      );
      const id = rows[0].id as string;

      const deadline = Date.now() + 25_000;
      while ((await stateOf(id))?.state === "active" && Date.now() < deadline) await wait(500);
      expect((await stateOf(id))?.state).toBe("retry");
    } finally {
      await pool.query("DELETE FROM pgboss.job WHERE name = $1", [name]);
      await boss.stop();
    }
  }, 40_000);

  test("a long job on a live worker keeps its claim past the heartbeat interval and runs once", async () => {
    const name = "test.heartbeat-alive";
    const boss = new PgBossQueue(config().databaseUrl, { concurrency: 1, pollingIntervalSeconds: 0.5, heartbeatSeconds: 10, superviseIntervalSeconds: 1 });
    let runs = 0;
    let aborted = false;
    try {
      await boss.work({
        [name]: async (_payload, meta) => {
          runs += 1;
          await wait(14_000);
          aborted = !!meta.signal?.aborted;
        },
      });
      await boss.send(name, { n: 1 });
      const deadline = Date.now() + 30_000;
      let state: string | undefined;
      while (Date.now() < deadline) {
        state = (await pool.query("SELECT state FROM pgboss.job WHERE name = $1", [name])).rows[0]?.state;
        if (state === "completed") break;
        await wait(500);
      }
      expect(state).toBe("completed");
      expect(runs).toBe(1);
      expect(aborted).toBe(false);
    } finally {
      await pool.query("DELETE FROM pgboss.job WHERE name = $1", [name]);
      await boss.stop();
    }
  }, 40_000);
});
