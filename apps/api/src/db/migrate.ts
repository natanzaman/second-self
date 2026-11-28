import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type pg from "pg";
import { apiRoot } from "../config";
import { getPool } from "./index";

// A small migrator: the .sql files in migrations/ run once each, in name order,
// each inside its own transaction.

export async function migrate(pool: pg.Pool = getPool(), directory = path.join(apiRoot(), "migrations")): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    // One migrator at a time, however many processes boot together.
    await client.query("SELECT pg_advisory_lock(727274)");
    await client.query("CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await client.query<{ name: string }>("SELECT name FROM migrations")).rows.map((row) => row.name));

    for (const file of readdirSync(directory).filter((name) => name.endsWith(".sql")).sort()) {
      const name = path.basename(file, ".sql");
      if (done.has(name)) continue;

      await client.query("BEGIN");
      try {
        await client.query(readFileSync(path.join(directory, file), "utf8"));
        await client.query("INSERT INTO migrations (name) VALUES ($1)", [name]);
        await client.query("COMMIT");
        applied.push(name);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${name} failed: ${(error as Error).message}`);
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(727274)").catch(() => undefined);
    client.release();
  }
  return applied;
}
