import { Encrypter } from "age-encryption";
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
  /**
   * How many proxies stand between the internet and this server, each adding
   * to X-Forwarded-For. The caller's address is the entry that many places from
   * the right (the socket's peer counting as the first), so an entry the caller
   * wrote itself is never taken. 0 means no proxy: forwarded headers are ignored.
   */
  trustedProxyHops: number;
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
  /**
   * How reminders behave when they get no answer, by default: the owner's own
   * settings, when set, take the place of each (`reminderPolicy` in
   * src/domain/reminder-engine.ts). A reminder is sent when it is due, nudges again every
   * `nudgeAfterMinutes` while unanswered, and after `maxNudges` notifications in
   * a row with no answer it stops and becomes a check-in in the inbox instead.
   * There is no daily cap and there are no quiet hours.
   */
  reminders: { nudgeAfterMinutes: number; maxNudges: number };
  /** Nightly backups to a bucket the owner controls (src/backup). Null when off. */
  backup: BackupSettings | null;
  push: {
    /** Web push (VAPID). Null when the keys are not set. */
    web: { publicKey: string; privateKey: string; subject: string } | null;
    /** Apple Push Notification service, token-based. Null when the key is not set. */
    ios: { key: string; keyId: string; teamId: string; bundleId: string; host: string } | null;
  };
}

/** Where backups go: any S3-compatible bucket (the owner uses Cloudflare R2). */
export interface BackupBucketSettings {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  forcePathStyle: boolean;
}

export interface BackupSettings extends BackupBucketSettings {
  /** The owner's age public key (age1...). The server can encrypt to it, never decrypt. */
  recipient: string;
  /** When the nightly run starts, as cron in UTC. */
  cron: string;
  /** Database dumps older than this many days are deleted from the bucket. Files never are. */
  keepDays: number;
  /** The pg_dump to run. Its major version must be at least the server's. */
  pgDump: string;
}

const BACKUP_BUCKET_REQUIRED = ["BACKUP_S3_ENDPOINT", "BACKUP_S3_BUCKET", "BACKUP_S3_ACCESS_KEY_ID", "BACKUP_S3_SECRET_ACCESS_KEY"] as const;
const BACKUP_REQUIRED = [...BACKUP_BUCKET_REQUIRED, "BACKUP_AGE_RECIPIENT"] as const;

/**
 * The bucket settings alone, for the restore command (which needs no recipient).
 * Null when none of them is set; an error naming the missing ones when some are.
 */
export function backupBucketSettings(env: NodeJS.ProcessEnv = process.env, required: readonly string[] = BACKUP_BUCKET_REQUIRED): BackupBucketSettings | null {
  const set = (name: string) => Boolean(env[name]?.trim());
  if (!required.some(set)) return null;
  const missing = required.filter((name) => !set(name));
  // Names only, never a value: one of them is a secret.
  if (missing.length > 0) throw new Error(`Backups are half set up: ${missing.join(", ")} must be set too (or every BACKUP_ setting left empty to turn backups off).`);
  return {
    endpoint: env.BACKUP_S3_ENDPOINT!.trim().replace(/\/+$/, ""),
    bucket: env.BACKUP_S3_BUCKET!.trim(),
    accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID!.trim(),
    secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY!.trim(),
    region: env.BACKUP_S3_REGION?.trim() || "auto",
    forcePathStyle: env.BACKUP_S3_FORCE_PATH_STYLE === "true",
  };
}

/** A cron line pg-boss takes: five fields of digits and * , - / only. */
const CRON = /^(\S+\s+){4}\S+$/;
const CRON_FIELD = /^[\d*,\-/]+$/;

function backupSettings(env: NodeJS.ProcessEnv): BackupSettings | null {
  const bucket = backupBucketSettings(env, BACKUP_REQUIRED);
  if (!bucket) return null;
  const recipient = env.BACKUP_AGE_RECIPIENT!.trim();
  // Never echo the value: an identity pasted here by mistake is a private key.
  if (recipient.startsWith("AGE-SECRET-KEY-")) throw new Error("BACKUP_AGE_RECIPIENT holds a private age identity. Set the public key (age1...) instead, and keep the identity off the server.");
  try {
    new Encrypter().addRecipient(recipient);
  } catch {
    throw new Error("BACKUP_AGE_RECIPIENT must be an age public key (age1...), as age-keygen prints it.");
  }
  const cron = env.BACKUP_CRON?.trim() || "17 3 * * *";
  if (!CRON.test(cron) || !cron.split(/\s+/).every((field) => CRON_FIELD.test(field))) throw new Error("BACKUP_CRON must be a five-field cron line, such as 17 3 * * *.");
  return {
    ...bucket,
    recipient,
    cron,
    keepDays: wholeInRange("BACKUP_KEEP_DAYS", env.BACKUP_KEEP_DAYS, 30, 1, 3650),
    pgDump: env.BACKUP_PG_DUMP?.trim() || "pg_dump",
  };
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


/** Unset (or empty) is the fallback; anything else must be a whole number in range, or the server refuses to start. */
function wholeInRange(name: string, value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  return number;
}

/** A mistyped "production" must not run as development, whose secret is public: anything unknown refuses to start. */
function environment(value: string | undefined): Environment {
  if (!value) return "development";
  if (value === "production" || value === "development" || value === "test") return value;
  throw new Error("NODE_ENV must be production, development or test (or unset, for development).");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode = environment(env.NODE_ENV);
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
    port: wholeInRange("PORT", env.PORT, 3000, 1, 65535),
    host: env.HOST || "0.0.0.0",
    databaseUrl: localDatabaseUrl(databaseUrl, env),
    secretKeyBase,
    encryptionKey: env.ENCRYPTION_KEY || secretKeyBase,
    setupToken: env.SETUP_TOKEN || null,
    // Render: Cloudflare, then two of Render's own proxies (see "Behind Render's proxy" in the README).
    trustedProxyHops: wholeInRange("TRUSTED_PROXY_HOPS", env.TRUSTED_PROXY_HOPS, mode === "production" ? 3 : 0, 0, 10),
    secureCookies: mode === "production" && env.FORCE_SSL !== "false",
    jobsInProcess: env.JOBS_IN_PROCESS !== "false",
    jobConcurrency: wholeInRange("JOB_CONCURRENCY", env.JOB_CONCURRENCY, 2, 1, 100),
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
    reminders: {
      // The same ranges the owner can choose from in the app, so the app never steps from a value the server would refuse.
      nudgeAfterMinutes: wholeInRange("REMINDER_NUDGE_MINUTES", env.REMINDER_NUDGE_MINUTES, 60, 5, 1440),
      maxNudges: wholeInRange("REMINDER_MAX_NUDGES", env.REMINDER_MAX_NUDGES, 3, 1, 10),
    },
    backup: backupSettings(env),
    push: {
      web:
        env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
          ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT || env.PUBLIC_URL || "mailto:owner@localhost" }
          : null,
      ios:
        env.APNS_KEY && env.APNS_KEY_ID && env.APNS_TEAM_ID && env.APNS_BUNDLE_ID
          ? {
              // The .p8 file's contents. A value pasted on one line with a literal backslash-n between lines works too.
              key: env.APNS_KEY.split("\\n").join("\n"),
              keyId: env.APNS_KEY_ID,
              teamId: env.APNS_TEAM_ID,
              bundleId: env.APNS_BUNDLE_ID,
              // TestFlight and App Store builds use production; a development build uses the sandbox.
              host:
                env.APNS_HOST ||
                (env.APNS_ENVIRONMENT === "development" || env.APNS_ENVIRONMENT === "sandbox" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com"),
            }
          : null,
    },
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
