import { spawn } from "node:child_process";
import { once } from "node:events";
import type { Readable } from "node:stream";
import pg from "pg";
import { parse } from "pg-connection-string";

// pg_dump and pg_restore, run as child processes. The connection goes to them
// as libpq's PG* variables rather than on the command line, so the password
// never shows in a process list, and the child gets no other variable from
// the server's environment (no provider key reaches it).

/**
 * libpq's environment for the server node-pg would reach with this connection
 * string, plus what a child process needs to run. Each value is resolved the
 * way node-pg resolves it (the string first, then the shell's PG* variables,
 * then its defaults), so a check made through node-pg (such as the restore's
 * "is it empty?") and the pg tool always talk to the same server and database.
 */
export function libpqEnvironment(databaseUrl: string): NodeJS.ProcessEnv {
  const resolved = new pg.Client({ connectionString: databaseUrl }) as unknown as { host: string; port: number; user: string; database: string; password: string | null };
  const parsed = parse(databaseUrl) as Record<string, unknown>;
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, LANG: "C.UTF-8", PGCONNECT_TIMEOUT: "30", PGAPPNAME: "second-self-backup" };
  const put = (name: string, value: unknown) => {
    if ((typeof value === "string" && value !== "") || typeof value === "number") env[name] = String(value);
  };
  put("PGHOST", resolved.host);
  put("PGPORT", resolved.port);
  put("PGUSER", resolved.user);
  put("PGPASSWORD", resolved.password);
  put("PGDATABASE", resolved.database);
  Object.assign(env, tlsEnvironment(parsed));
  return env;
}

/**
 * node-pg treats sslmode prefer, require and verify-ca as verify-full (the
 * server's certificate checked against the system's CAs), no-verify as
 * encryption without a check, and no sslmode as no TLS. libpq 16 and later
 * do the same with these settings (sslrootcert=system is its system CA store).
 */
function tlsEnvironment(parsed: Record<string, unknown>): NodeJS.ProcessEnv {
  const mode = (typeof parsed.sslmode === "string" ? parsed.sslmode : process.env.PGSSLMODE) || "";
  const rootCert = typeof parsed.sslrootcert === "string" ? parsed.sslrootcert : null;
  if (parsed.uselibpqcompat === "true" && mode) return { PGSSLMODE: mode, ...(rootCert ? { PGSSLROOTCERT: rootCert } : {}) };
  switch (mode) {
    case "prefer":
    case "require":
    case "verify-ca":
    case "verify-full":
      return { PGSSLMODE: "verify-full", PGSSLROOTCERT: rootCert ?? "system" };
    case "no-verify":
      return { PGSSLMODE: "require" };
    default:
      return { PGSSLMODE: "disable" };
  }
}

/** A plain sentence for a pg tool's failure. Its own output can name tables and the server, so it is never passed on. */
function plainFailure(tool: string, code: number | null, stderr: string): string {
  if (/server version mismatch|unsupported version/i.test(stderr)) return `The database dump failed: ${tool} is older than the database server.`;
  if (/could not obtain lock|lock timeout|statement timeout[\s\S]*LOCK TABLE/i.test(stderr)) return `The database dump failed: ${tool} could not get a lock in time (a table was held by something else).`;
  if (/could not connect|connection to server|password authentication failed/i.test(stderr)) return `The database dump failed: ${tool} could not connect to the database.`;
  return `The database dump failed (${tool} exited with code ${code ?? "none"}).`;
}

export interface Dump {
  /** pg_dump's custom-format output. */
  stream: Readable;
  /** Resolves when pg_dump exits cleanly; rejects with a plain message otherwise. */
  finished: Promise<void>;
  /** Stops pg_dump, when nothing will read the rest of its output. */
  stop(): void;
}

/**
 * A full logical dump in pg_dump's custom format: compressed, and restorable
 * table by table with pg_restore. Streamed: nothing is held in memory or on disk.
 */
export function dumpDatabase(databaseUrl: string, pgDump: string, lockWaitMs: number): Dump {
  // A table held by something else (a migration) fails the dump instead of making it wait all night.
  const child = spawn(pgDump, ["--format=custom", "--no-password", `--lock-wait-timeout=${lockWaitMs}`], { env: libpqEnvironment(databaseUrl), stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderr.length < 4000) stderr += chunk.toString();
  });
  const finished = (async () => {
    const [code] = (await Promise.race([once(child, "close"), once(child, "error").then(([error]) => Promise.reject(error))])) as [number | null];
    if (code !== 0) throw new Error(plainFailure("pg_dump", code, stderr));
  })().catch((error: Error & { code?: string }) => {
    if (error.code === "ENOENT") throw new Error("The database dump failed: pg_dump is not installed.");
    throw error;
  });
  return {
    stream: child.stdout,
    finished,
    stop: () => {
      child.stdout.destroy();
      child.kill();
    },
  };
}

/** Restores a custom-format dump from `input` into the (empty) database at `databaseUrl`. */
export async function restoreDatabase(input: Readable, databaseUrl: string, pgRestore: string): Promise<void> {
  const env = libpqEnvironment(databaseUrl);
  // Owners and grants belong to the server the dump came from; here everything belongs to whoever restores.
  const child = spawn(pgRestore, ["--no-owner", "--no-privileges", "--exit-on-error", "--single-transaction", "--no-password", `--dbname=${env.PGDATABASE ?? ""}`], {
    env,
    stdio: ["pipe", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderr.length < 8000) stderr += chunk.toString();
  });
  const closed = once(child, "close");
  const failedToStart = once(child, "error").then(([error]) => Promise.reject(error));
  let inputError: Error | null = null;
  input.on("error", (error) => {
    inputError = error;
    child.stdin.destroy();
  });
  child.stdin.on("error", () => undefined);
  input.pipe(child.stdin);
  try {
    const [code] = (await Promise.race([closed, failedToStart])) as [number | null];
    if (inputError) throw inputError;
    // The restore runs on the owner's own machine, so pg_restore's own words are shown to him.
    if (code !== 0) throw new Error(`pg_restore failed (exit code ${code}):\n${stderr.trim()}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`${pgRestore} was not found. Install PostgreSQL's client tools, or pass --pg-restore with its path.`);
    throw error;
  }
}
