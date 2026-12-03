import { Kysely, PostgresDialect, type Transaction } from "kysely";
import pg from "pg";
import { config } from "../config";
import type { Database } from "./schema";

// One Postgres database holds the records, the embeddings and the job queue.

// Ids fit comfortably in a JavaScript number; a calendar day is not an instant.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => Number(value));
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

export type Db = Kysely<Database> | Transaction<Database>;

let pool: pg.Pool | null = null;
let kysely: Kysely<Database> | null = null;

/** An idle connection that drops is replaced on next use; without a listener it would end the process. */
const quietly = (name: string) => (error: Error) => console.error(`${name} connection lost: ${error.constructor.name}`);

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({ connectionString: config().databaseUrl, max: 10 });
    pool.on("error", quietly("database"));
  }
  return pool;
}

export function db(): Kysely<Database> {
  kysely ??= new Kysely<Database>({ dialect: new PostgresDialect({ pool: getPool() }) });
  return kysely;
}

let locks: pg.Pool | null = null;

/**
 * A few connections kept apart for holding per-entry locks while a pipeline
 * job works. The work itself uses the main pool, so a job holding a lock never
 * waits on a connection that another lock holder has taken.
 */
export function lockPool(): pg.Pool {
  if (!locks) {
    locks = new pg.Pool({ connectionString: config().databaseUrl, max: 6, idleTimeoutMillis: 30_000 });
    locks.on("error", quietly("lock"));
  }
  return locks;
}

export async function closeDb(): Promise<void> {
  const open = kysely;
  const openLocks = locks;
  kysely = null;
  pool = null;
  locks = null;
  await open?.destroy();
  await openLocks?.end();
}

/** jsonb parameters are always sent as JSON text. */
export function json(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/** A pgvector literal. */
export function vector(values: number[]): string {
  return `[${values.join(",")}]`;
}
