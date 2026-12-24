import pg from "pg";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { config } from "../src/config";
import { PgBossQueue } from "../src/pipeline/queue";

// Workers are told of a job rather than finding it on their next poll. The
// polls here are far longer than the waits, so only an announcement (or the
// look a worker takes after each job) can have started anything in time.

const LONG_POLL = 30;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(done: () => boolean, ms: number): Promise<number> {
  const started = Date.now();
  while (!done() && Date.now() - started < ms) await wait(10);
  return Date.now() - started;
}

let pool: pg.Pool;
let boss: PgBossQueue;
beforeEach(() => {
  pool = new pg.Pool({ connectionString: config().databaseUrl });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await boss.stop();
  await pool.query("DELETE FROM pgboss.job WHERE name LIKE 'test.notify-%'");
  await pool.end();
});

/** Past each worker's first look, so an idle worker is waiting out its poll. */
const settle = () => wait(500);

describe("starting jobs as they are sent", () => {
  test("a job sent to an idle worker starts at once, on a queue an earlier version made", async () => {
    const name = "test.notify-one";
    boss = new PgBossQueue(config().databaseUrl, { concurrency: 1, pollingIntervalSeconds: LONG_POLL });
    await boss.send(name, {});
    await pool.query("UPDATE pgboss.queue SET notify = false WHERE name = $1", [name]);
    await pool.query("DELETE FROM pgboss.job WHERE name = $1", [name]);
    await boss.stop();

    boss = new PgBossQueue(config().databaseUrl, { concurrency: 2, pollingIntervalSeconds: LONG_POLL });
    let ran = 0;
    await boss.work({ [name]: async () => void (ran += 1) });
    await settle();
    await boss.send(name, {});
    expect(await until(() => ran === 1, 5000)).toBeLessThan(1500);
  });

  test("a chain of six passes, each sending the next, does not wait between them", async () => {
    const names = Array.from({ length: 6 }, (_, index) => `test.notify-chain${index}`);
    boss = new PgBossQueue(config().databaseUrl, { concurrency: 2, pollingIntervalSeconds: LONG_POLL });
    const ran: string[] = [];
    await boss.work(
      Object.fromEntries(
        names.map((name, index) => [
          name,
          async () => {
            ran.push(name);
            if (names[index + 1]) await boss.send(names[index + 1]!, {});
          },
        ]),
      ),
    );
    await settle();
    await boss.send(names[0]!, {});
    expect(await until(() => ran.length === 6, 10_000)).toBeLessThan(3000);
    expect(ran).toEqual(names);
  });

  test("more jobs than workers, waiting since before the workers started, run one after another", async () => {
    const name = "test.notify-backlog";
    boss = new PgBossQueue(config().databaseUrl, { concurrency: 2, pollingIntervalSeconds: LONG_POLL });
    for (let n = 0; n < 7; n++) await boss.send(name, { n });
    const ran: number[] = [];
    await boss.work({ [name]: async ({ n }) => void ran.push(n) });
    expect(await until(() => ran.length === 7, 10_000)).toBeLessThan(3000);
    expect([...ran].sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  test("a dropped listener comes back, and a job sent meanwhile is found", async () => {
    const name = "test.notify-reconnect";
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    boss = new PgBossQueue(config().databaseUrl, { concurrency: 1, pollingIntervalSeconds: LONG_POLL });
    let ran = 0;
    await boss.work({ [name]: async () => void (ran += 1) });
    await settle();
    const { rowCount } = await pool.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND (query LIKE 'LISTEN %' OR query LIKE '%pg_listening_channels%')",
    );
    expect(rowCount).toBe(1);
    await wait(100);
    await boss.send(name, {});
    expect(await until(() => ran === 1, 10_000)).toBeLessThan(5000);
    await settle();
    await boss.send(name, {});
    expect(await until(() => ran === 2, 5000)).toBeLessThan(1500);
    // The name of the error, never what it says.
    for (const [line] of errors.mock.calls) expect(line).toMatch(/^job queue error: \w+$/);
  });
});

test("idle workers ask far less often than once a second", async () => {
  const name = "test.notify-idle";
  boss = new PgBossQueue(config().databaseUrl, { concurrency: 2 });
  await boss.work({ [name]: async () => undefined });
  await settle();
  const query = vi.spyOn(pg.Client.prototype, "query");
  await wait(5000);
  const fetches = query.mock.calls.filter(([text]) => JSON.stringify(text ?? "").includes("SKIP LOCKED"));
  // Two workers polling every second would have asked about ten times.
  expect(fetches.length).toBeLessThanOrEqual(3);
});

test("a warning from the queue is logged by its type alone", async () => {
  boss = new PgBossQueue(config().databaseUrl, { concurrency: 1 });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const emitter = (boss as unknown as { boss: { emit(event: string, value: unknown): void } }).boss;
  emitter.emit("warning", { message: "Slow: my journal text", data: { sql: "my journal text", values: ["my journal text"] } });
  emitter.emit("warning", { message: "my journal text", data: { type: "listen_notify_unavailable", error: "my journal text" } });
  expect(warn.mock.calls).toEqual([["job queue warning: unspecified"], ["job queue warning: listen_notify_unavailable"]]);
});
