import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Everything the server reads from its environment, in one place.

export type Environment = "development" | "test" | "production";

export interface Config {
  env: Environment;
  port: number;
  host: string;
  databaseUrl: string;
  /** Signs sessions' CSRF tokens, upload ids and local media links. */
  secretKeyBase: string;
  /** Encrypts the second-factor secret at rest. */
  encryptionKey: string;
  /** Required to create the account when set, and always required in production. */
  setupToken: string | null;
  /** False only for trying a production build on localhost without TLS. */
  secureCookies: boolean;
  /** Run the job worker inside the web process. */
  jobsInProcess: boolean;
  jobConcurrency: number;
  /** Origins other than our own that may call the API with credentials (the Expo web dev server). */
  corsOrigins: string[];
  /** Absolute base for links handed to clients, when it cannot be read off the request. */
  publicUrl: string | null;
  /** The built web app. A missing directory is fine. */
  webDist: string;
  storage: {
    driver: "local" | "s3";
    root: string;
    bucket: string | null;
    endpoint: string | null;
    region: string;
    accessKeyId: string | null;
    secretAccessKey: string | null;
    forcePathStyle: boolean;
  };
  sessionDays: number;
}

const DEVELOPMENT_SECRET = "second-self-development-secret-not-for-production-use-0123456789abcdef";

/** The package directory (the one holding migrations/ and rulebooks/), from source or from dist. */
export function apiRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    if (existsSync(path.join(dir, "migrations")) && existsSync(path.join(dir, "rulebooks"))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
}

/**
 * "postgres:///name" means a local database over the Unix socket as the current
 * system user, the way psql and Rails read it. node-pg needs both spelled out.
 * The socket folder differs by platform: Homebrew Postgres and Postgres.app on
 * macOS use /tmp, Linux packages use /var/run/postgresql. PGHOST overrides it.
 */
export function localDatabaseUrl(
  url: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const match = url.match(/^(postgres(?:ql)?):\/\/\/([^?]+)$/);
  if (!match) return url;
  const user = encodeURIComponent(env.PGUSER || os.userInfo().username);
  const socketFolder = env.PGHOST || (platform === "darwin" ? "/tmp" : "/var/run/postgresql");
  return `${match[1]}://${user}@/${match[2]}?host=${socketFolder}`;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode = (env.NODE_ENV === "production" || env.NODE_ENV === "test" ? env.NODE_ENV : "development") as Environment;
  const root = apiRoot();

  const secretKeyBase = env.SECRET_KEY_BASE || (mode === "production" ? "" : DEVELOPMENT_SECRET);
  if (!secretKeyBase) throw new Error("SECRET_KEY_BASE must be set in production.");

  // Tests wipe their database between cases, so they never read DATABASE_URL:
  // a shell that points it at real data must not be able to aim the tests there.
  const databaseUrl =
    mode === "test"
      ? env.TEST_DATABASE_URL || "postgres:///second_self_api_test"
      : env.DATABASE_URL || (mode === "development" ? "postgres:///second_self_development" : "");
  if (!databaseUrl) throw new Error("DATABASE_URL must be set in production.");

  const bucket = env.S3_BUCKET || null;

  return {
    env: mode,
    port: Number(env.PORT || 3000),
    host: env.HOST || "0.0.0.0",
    databaseUrl: localDatabaseUrl(databaseUrl, env),
    secretKeyBase,
    encryptionKey: env.ENCRYPTION_KEY || secretKeyBase,
    setupToken: env.SETUP_TOKEN || null,
    secureCookies: mode === "production" && env.FORCE_SSL !== "false",
    jobsInProcess: env.JOBS_IN_PROCESS !== "false",
    jobConcurrency: Number(env.JOB_CONCURRENCY || 2),
    corsOrigins: (env.CORS_ORIGINS || "").split(",").map((origin) => origin.trim()).filter(Boolean),
    publicUrl: env.PUBLIC_URL ? env.PUBLIC_URL.replace(/\/+$/, "") : null,
    webDist: path.resolve(env.WEB_DIST || path.join(root, "../app/dist")),
    storage: {
      driver: bucket ? "s3" : "local",
      root: path.resolve(env.STORAGE_ROOT || path.join(root, mode === "test" ? "tmp/storage" : "storage")),
      bucket,
      endpoint: env.S3_ENDPOINT || null,
      region: env.S3_REGION || "auto",
      accessKeyId: env.S3_ACCESS_KEY_ID || null,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY || null,
      forcePathStyle: env.S3_FORCE_PATH_STYLE === "true",
    },
    sessionDays: 30,
  };
}

let current: Config | null = null;

export function config(): Config {
  current ??= loadConfig();
  return current;
}

/** Tests change the environment and ask for it to be read again. */
export function resetConfig(): void {
  current = null;
}
