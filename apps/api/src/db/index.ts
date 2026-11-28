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

export function getPool(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: config().databaseUrl, max: 10 });
  return pool;
}

export function db(): Kysely<Database> {
  kysely ??= new Kysely<Database>({ dialect: new PostgresDialect({ pool: getPool() }) });
  return kysely;
}

export async function closeDb(): Promise<void> {
  const open = kysely;
  kysely = null;
  pool = null;
  await open?.destroy();
}

/** jsonb parameters are always sent as JSON text. */
export function json(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/** A pgvector literal. */
export function vector(values: number[]): string {
  return `[${values.join(",")}]`;
}
