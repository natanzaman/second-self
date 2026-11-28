import pg from "pg";
import { loadConfig } from "../../src/config";
import { migrate } from "../../src/db/migrate";

// Once per test run: make sure the test database exists and is migrated.
export default async function setup(): Promise<void> {
  process.env.NODE_ENV = "test";
  const databaseUrl = loadConfig().databaseUrl;
  const name = databaseUrl.match(/\/([^/?]+)(?:\?.*)?$/)![1]!;

  const admin = new pg.Client({ connectionString: databaseUrl.replace(`/${name}`, "/postgres") });
  await admin.connect();
  const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
  if (exists.rowCount === 0) await admin.query(`CREATE DATABASE "${name.replace(/"/g, "")}"`);
  await admin.end();

  const pool = new pg.Pool({ connectionString: databaseUrl });
  await migrate(pool);
  await pool.end();
}
