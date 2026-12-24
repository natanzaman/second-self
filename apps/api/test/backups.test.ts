import * as age from "age-encryption";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { PgBossQueue } from "../src/pipeline/queue";
import { PART_SIZE } from "../src/backup/bucket";
import { BACKUP_JOB, backupStatus, decryptStream, encryptStream, restoreBackup, runBackup, S3BackupBucket } from "../src/backup";
import { config, loadConfig, resetConfig } from "../src/config";
import { db, getPool } from "../src/db";
import { storage } from "../src/storage";
import { LocalStorage } from "../src/storage/local";
import { libpqEnvironment } from "../src/backup/postgres";
import { addAsset, attachFile, client, createOwner, textEntry } from "./support/helpers";
import { S3StandIn } from "./support/s3-standin";

// Nightly backups: an encrypted database dump and every stored file, once
// each, to an S3-compatible bucket, and the restore that brings them back.

const SECRET = "backup-secret-access-key-do-not-print-7f3a";
const JOURNAL = "Dinner with Maya at the harbour, the secret about the new job.";
const FILE_TEXT = "voice-memo-bytes: the words only the owner should ever hear";

let standIn: S3StandIn;
let identity: string;
let recipient: string;
let scratch: string;

beforeAll(async () => {
  standIn = new S3StandIn();
  await standIn.start();
  identity = await age.generateIdentity();
  recipient = await age.identityToRecipient(identity);
});

afterAll(async () => {
  await standIn.stop();
});

beforeEach(() => {
  standIn.reset();
  scratch = mkdtempSync(path.join(os.tmpdir(), "second-self-backup-test-"));
});

afterEach(() => {
  for (const key of Object.keys(process.env)) if (key.startsWith("BACKUP_")) delete process.env[key];
  resetConfig();
  rmSync(scratch, { recursive: true, force: true });
});

function settings(): Record<string, string> {
  return {
    BACKUP_S3_ENDPOINT: standIn.endpoint,
    BACKUP_S3_BUCKET: standIn.bucket,
    BACKUP_S3_ACCESS_KEY_ID: "backup-access-key-id",
    BACKUP_S3_SECRET_ACCESS_KEY: SECRET,
    BACKUP_S3_FORCE_PATH_STYLE: "true",
    BACKUP_AGE_RECIPIENT: recipient,
  };
}

function turnOn(extra: Record<string, string> = {}): void {
  Object.assign(process.env, settings(), extra);
  resetConfig();
}

/** A file on disk with known bytes, attached to a text entry's new input. */
async function storedFile(text: string): Promise<string> {
  const entry = await textEntry(JOURNAL);
  const asset = await addAsset(entry, { kind: "audio" });
  const file = path.join(scratch, `${createHash("md5").update(text).digest("hex")}.m4a`);
  writeFileSync(file, text);
  await attachFile(asset, file, "audio/mp4");
  const row = await db().selectFrom("files").select("key").where("asset_id", "=", asset.id).executeTakeFirstOrThrow();
  return row.key;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

/** A bucket that stops at the first upload matching `at` until the test lets it go. */
function gatedBucket(at: (key: string) => boolean) {
  const reached = deferred();
  const gate = deferred();
  const bucket = new (class extends S3BackupBucket {
    override async upload(...args: Parameters<S3BackupBucket["upload"]>): Promise<number> {
      if (at(args[0])) {
        reached.resolve();
        await gate.promise;
      }
      return super.upload(...args);
    }
  })(config().backup!);
  return { bucket, reached: reached.promise, release: gate.resolve };
}

/** A stored file of `size` bytes, attached to a new input. */
async function bigStoredFile(size: number): Promise<{ key: string; bytes: Buffer }> {
  const entry = await textEntry(JOURNAL);
  const asset = await addAsset(entry, { kind: "video" });
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i += 4096) bytes.writeUInt32BE(i, i);
  const file = path.join(scratch, `big-${size}.mp4`);
  writeFileSync(file, bytes);
  await attachFile(asset, file, "video/mp4");
  const row = await db().selectFrom("files").select("key").where("asset_id", "=", asset.id).executeTakeFirstOrThrow();
  return { key: row.key, bytes };
}

async function decrypted(key: string): Promise<Buffer> {
  const body = standIn.objects.get(key)!.body;
  const chunks: Buffer[] = [];
  for await (const chunk of await decryptStream(Readable.from([body]), identity)) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe("backup settings", () => {
  test("backups are off when nothing is set", async () => {
    expect(loadConfig({ NODE_ENV: "test" }).backup).toBeNull();
    expect(await runBackup()).toBeNull();
    expect(standIn.log).toEqual([]);
    expect(await backupStatus()).toEqual({ enabled: false, last_run: null, last_success_at: null, overdue: false });
  });

  test("a partial set refuses to start, naming what is missing and never a value", () => {
    const partial = { NODE_ENV: "test", BACKUP_S3_BUCKET: "b", BACKUP_S3_SECRET_ACCESS_KEY: SECRET };
    expect(() => loadConfig(partial)).toThrow(/BACKUP_S3_ENDPOINT, BACKUP_S3_ACCESS_KEY_ID, BACKUP_AGE_RECIPIENT/);
    try {
      loadConfig(partial);
    } catch (error) {
      expect((error as Error).message).not.toContain(SECRET);
    }
  });

  test("a recipient that is not an age public key, or an identity in its place, is refused", () => {
    expect(() => loadConfig({ NODE_ENV: "test", ...settings(), BACKUP_AGE_RECIPIENT: "age1nonsense" })).toThrow(/BACKUP_AGE_RECIPIENT/);
    const asIdentity = () => loadConfig({ NODE_ENV: "test", ...settings(), BACKUP_AGE_RECIPIENT: identity });
    expect(asIdentity).toThrow(/public key/);
    try {
      asIdentity();
    } catch (error) {
      expect((error as Error).message).not.toContain(identity);
    }
  });

  test("defaults: R2's region, a nightly time, thirty days of dumps; bad values refuse to start", () => {
    const loaded = loadConfig({ NODE_ENV: "test", ...settings() }).backup!;
    expect([loaded.region, loaded.cron, loaded.keepDays]).toEqual(["auto", "17 3 * * *", 30]);
    expect(() => loadConfig({ NODE_ENV: "test", ...settings(), BACKUP_KEEP_DAYS: "0" })).toThrow(/BACKUP_KEEP_DAYS/);
    expect(() => loadConfig({ NODE_ENV: "test", ...settings(), BACKUP_CRON: "every night" })).toThrow(/BACKUP_CRON/);
  });

  test("the job has the long expiry a first upload of every file needs", async () => {
    const { expireInSeconds } = await import("../src/pipeline/queue");
    expect(expireInSeconds(BACKUP_JOB)).toBeGreaterThanOrEqual(6 * 3600);
  });
});

describe("a backup run", () => {
  test("a lost lock connection fails the run without taking the process down, and the next run works", async () => {
    turnOn();
    await storedFile("one");
    const { bucket, reached, release } = gatedBucket((key) => key.startsWith("files/"));
    const running = runBackup({ bucket });
    running.catch(() => undefined);
    await reached;
    const killed = await getPool().query("SELECT pg_terminate_backend(pid) AS done FROM pg_locks WHERE locktype = 'advisory' AND objid = 727275 AND granted");
    expect(killed.rows).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await expect(running).rejects.toThrow(/lost its database connection/);
    const run = await db().selectFrom("backup_runs").selectAll().executeTakeFirstOrThrow();
    expect([run.status, run.error]).toEqual(["failed", "The backup lost its database connection and stopped."]);
    // The lock went with the connection, and no broken connection went back to the pool.
    for (let i = 0; i < 5; i += 1) await getPool().query("SELECT 1");
    expect(await runBackup()).toMatchObject({ status: "succeeded" });
  });

  test("uploads an encrypted dump and each landed file, and records the run", async () => {
    turnOn();
    const first = await storedFile(FILE_TEXT);
    const second = await storedFile("second file");
    // An upload no entry has yet, whose bytes never landed, is left for a later night.
    await db().insertInto("files").values({ key: "neverlanded01", filename: "a.m4a", content_type: "audio/mp4", byte_size: 10 }).execute();

    const result = await runBackup();
    expect(result).toMatchObject({ status: "succeeded", files_added: 2 });

    const dumps = standIn.keys("db/").filter((key) => key.endsWith(".dump.age"));
    expect(dumps).toHaveLength(1);
    expect(dumps[0]).toMatch(/^db\/\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\.dump\.age$/);
    // Marked complete once pg_dump exited cleanly; the marker is written after the dump.
    const marker = dumps[0]!.replace(/\.dump\.age$/, ".ok");
    expect(standIn.keys("db/")).toEqual([dumps[0], marker]);
    expect(standIn.writes("db/")).toEqual([dumps[0], marker]);
    expect(standIn.keys("files/")).toEqual([`files/${first}.age`, `files/${second}.age`].sort());

    // Encrypted: an age header, no plain journal text or file bytes.
    for (const key of standIn.keys().filter((key) => !key.endsWith(".ok"))) {
      const body = standIn.objects.get(key)!.body;
      expect(body.subarray(0, 21).toString()).toBe("age-encryption.org/v1");
      expect(body.includes(Buffer.from("Dinner with Maya"))).toBe(false);
      expect(body.includes(Buffer.from("voice-memo-bytes"))).toBe(false);
    }
    expect((await decrypted(`files/${first}.age`)).toString()).toBe(FILE_TEXT);
    // The dump is pg_dump's custom format.
    expect((await decrypted(dumps[0]!)).subarray(0, 5).toString()).toBe("PGDMP");

    const run = await db().selectFrom("backup_runs").selectAll().executeTakeFirstOrThrow();
    expect(run).toMatchObject({ status: "succeeded", files_added: 2, error: null, dump_key: dumps[0] });
    expect(Number(run.bytes)).toBe(standIn.keys().filter((key) => !key.endsWith(".ok")).reduce((sum, key) => sum + standIn.objects.get(key)!.body.length, 0));
    expect(run.finished_at).not.toBeNull();
    const manifest = await db().selectFrom("backup_files").select("file_key").orderBy("file_key").execute();
    expect(manifest.map((row) => row.file_key)).toEqual([first, second].sort());
  });

  test("a second run uploads no file twice, and a new file once", async () => {
    turnOn();
    await storedFile("one");
    await runBackup();
    const third = await storedFile("two");
    standIn.log = [];

    expect(await runBackup()).toMatchObject({ status: "succeeded", files_added: 1 });
    expect(standIn.writes("files/")).toEqual([`files/${third}.age`]);
    expect(standIn.writes("db/")).toHaveLength(2); // the dump and its marker

    standIn.log = [];
    expect(await runBackup()).toMatchObject({ status: "succeeded", files_added: 0 });
    expect(standIn.writes("files/")).toEqual([]);
  });

  test("the same bucket name at another endpoint gets every file again", async () => {
    turnOn();
    const key = await storedFile("one");
    await runBackup();
    const elsewhere = new S3StandIn(standIn.bucket);
    await elsewhere.start();
    try {
      turnOn({ BACKUP_S3_ENDPOINT: elsewhere.endpoint });
      expect(await runBackup()).toMatchObject({ files_added: 1 });
      expect(elsewhere.keys("files/")).toEqual([`files/${key}.age`]);
      const manifest = await db().selectFrom("backup_files").select(["endpoint", "bucket", "plain_size", "encrypted_size"]).orderBy("endpoint").execute();
      expect(manifest.map((row) => row.endpoint).sort()).toEqual([standIn.endpoint, elsewhere.endpoint].sort());
      expect(manifest.every((row) => Number(row.plain_size) === 3 && Number(row.encrypted_size) > 3)).toBe(true);
    } finally {
      await elsewhere.stop();
    }
  });

  test("a file whose object went missing from the bucket is uploaded again", async () => {
    turnOn();
    const kept = await storedFile("kept");
    const lost = await storedFile("lost");
    await runBackup();
    standIn.objects.delete(`files/${lost}.age`);
    standIn.log = [];
    expect(await runBackup()).toMatchObject({ status: "succeeded", files_added: 1 });
    expect(standIn.writes("files/")).toEqual([`files/${lost}.age`]);
    expect(standIn.keys("files/")).toEqual([`files/${kept}.age`, `files/${lost}.age`].sort());
    expect((await decrypted(`files/${lost}.age`)).toString()).toBe("lost");
  });

  test("a different bucket gets every file again", async () => {
    turnOn();
    await storedFile("one");
    await runBackup();
    const other = new S3StandIn("another-bucket");
    await other.start();
    try {
      turnOn({ BACKUP_S3_ENDPOINT: other.endpoint, BACKUP_S3_BUCKET: other.bucket });
      expect(await runBackup()).toMatchObject({ files_added: 1 });
      expect(other.keys("files/")).toHaveLength(1);
    } finally {
      await other.stop();
    }
  });

  test("marked dumps older than BACKUP_KEEP_DAYS are pruned, unmarked ones after a day; files stay", async () => {
    turnOn({ BACKUP_KEEP_DAYS: "30" });
    await storedFile("one");
    const now = new Date("2026-12-03T03:17:00Z");
    const put = (key: string) => standIn.objects.set(key, { body: Buffer.from("x"), lastModified: new Date("2026-10-01T03:17:00Z") });
    const oldMarked = "db/2026-10-01T03-17-00Z";
    const recentMarked = "db/2026-11-20T03-17-00Z";
    const unmarkedTwoDays = "db/2026-12-01T03-17-00Z.dump.age";
    const unmarkedAnHour = "db/2026-12-03T02-17-00Z.dump.age";
    const oldFile = "files/aaaaaaaaold1.age";
    for (const key of [`${oldMarked}.dump.age`, `${oldMarked}.ok`, `${recentMarked}.dump.age`, `${recentMarked}.ok`, unmarkedTwoDays, unmarkedAnHour, oldFile]) put(key);

    const result = await runBackup({ now });
    expect(result).toMatchObject({ status: "succeeded", dumps_pruned: 2 });
    expect(standIn.keys("db/")).toEqual(
      [`${recentMarked}.dump.age`, `${recentMarked}.ok`, unmarkedAnHour, "db/2026-12-03T03-17-00Z.dump.age", "db/2026-12-03T03-17-00Z.ok"].sort(),
    );
    expect(standIn.objects.has(oldFile)).toBe(true);
    // A dump goes before its marker, so a marker never points at nothing it does not say is gone.
    expect(standIn.log.filter((line) => line.startsWith("DELETE"))).toEqual([`DELETE ${oldMarked}.dump.age`, `DELETE ${oldMarked}.ok`, `DELETE ${unmarkedTwoDays}`]);
  });

  test("a file over one part goes up in parts, and comes back whole", async () => {
    turnOn();
    const { key, bytes } = await bigStoredFile(PART_SIZE + 1024 * 1024);
    expect(await runBackup()).toMatchObject({ status: "succeeded", files_added: 1 });
    expect(standIn.log.filter((line) => line === `PART files/${key}.age`)).toHaveLength(2);
    expect(standIn.writes("files/")).toEqual([`files/${key}.age`]);
    expect((await decrypted(`files/${key}.age`)).equals(bytes)).toBe(true);
  });

  test("a part refused mid-upload aborts the multipart upload and leaves nothing behind", async () => {
    turnOn();
    const { key } = await bigStoredFile(PART_SIZE + 1024 * 1024);
    standIn.refuseParts = (objectKey) => objectKey === `files/${key}.age`;
    expect(await runBackup()).toMatchObject({ status: "partial", files_failed: 1 });
    expect(standIn.log).toContain(`ABORT files/${key}.age`);
    expect(standIn.openUploads()).toBe(0);
    expect(standIn.objects.has(`files/${key}.age`)).toBe(false);
    expect(await db().selectFrom("backup_files").selectAll().execute()).toEqual([]);
  });

  test("two runs at once: one works, the other stops at once", async () => {
    turnOn();
    await storedFile("one");
    const { bucket, reached, release } = gatedBucket((key) => key.startsWith("files/"));
    const first = runBackup({ bucket });
    await reached;
    expect(await runBackup()).toBeNull();
    release();
    expect(await first).toMatchObject({ status: "succeeded", files_added: 1 });
    expect(await db().selectFrom("backup_runs").select("status").execute()).toEqual([{ status: "succeeded" }]);
  });

  test("a bucket lock that refuses a delete is logged and the run carries on", async () => {
    turnOn({ BACKUP_KEEP_DAYS: "30" });
    const now = new Date("2026-12-03T03:17:00Z");
    const lockedDump = "db/2026-10-01T03-17-00Z";
    const freeDump = "db/2026-10-02T03-17-00Z";
    for (const key of [`${lockedDump}.dump.age`, `${lockedDump}.ok`, `${freeDump}.dump.age`, `${freeDump}.ok`]) standIn.objects.set(key, { body: Buffer.from("x"), lastModified: now });
    standIn.locked = (key) => key.startsWith(lockedDump);
    const warnings: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => void warnings.push(args.map(String).join(" ")));
    try {
      expect(await runBackup({ now })).toMatchObject({ status: "succeeded", dumps_pruned: 1 });
    } finally {
      spy.mockRestore();
    }
    expect(standIn.objects.has(`${lockedDump}.dump.age`)).toBe(true);
    expect(standIn.objects.has(`${lockedDump}.ok`)).toBe(true);
    expect(standIn.objects.has(`${freeDump}.dump.age`)).toBe(false);
    expect(warnings.join("\n")).toMatch(/could not delete .*ObjectLockedByBucketPolicy/);
  });

  test("pg_dump that streams its output and then fails leaves no dump and no marker", async () => {
    const script = path.join(scratch, "dying-pg-dump.sh");
    writeFileSync(script, '#!/bin/sh\npg_dump "$@"\nexit 3\n', { mode: 0o755 });
    turnOn({ BACKUP_PG_DUMP: script });
    await expect(runBackup()).rejects.toThrow(/database dump failed/);
    expect(standIn.writes("db/").filter((key) => key.endsWith(".dump.age"))).toHaveLength(1);
    expect(standIn.keys("db/")).toEqual([]);
    const run = await db().selectFrom("backup_runs").selectAll().executeTakeFirstOrThrow();
    expect([run.status, run.error, run.dump_key]).toEqual(["failed", "The database dump failed (pg_dump exited with code 3).", null]);
  });

  test("a refused or changed file is counted and named, the rest go on, and the run is partial", async () => {
    turnOn();
    const refused = await storedFile(FILE_TEXT);
    const changed = await storedFile("changed between check and read");
    const good = await storedFile("good");
    await db().insertInto("files").values({ key: "neverlanded03", filename: "a.m4a", content_type: "audio/mp4", byte_size: 10 }).execute();
    standIn.refuse = (key) => key === `files/${refused}.age`;
    const changedPath = new LocalStorage(config().storage.root).pathFor(changed);
    // The file grows after it was checked and before it is read.
    const files = storage();
    const read = files.read.bind(files);
    const spy = vi.spyOn(files, "read").mockImplementation(async (key, range) => {
      if (key === changed) appendFileSync(changedPath, " and more");
      return read(key, range);
    });
    const bucket = new S3BackupBucket(config().backup!);
    const result = await runBackup({ bucket }).finally(() => spy.mockRestore());
    expect(result).toMatchObject({ status: "partial", files_added: 1, files_failed: 2, files_skipped: 1 });
    const run = await db().selectFrom("backup_runs").selectAll().executeTakeFirstOrThrow();
    expect(run).toMatchObject({ status: "partial", files_added: 1, files_failed: 2, files_skipped: 1 });
    expect(run.finished_at).not.toBeNull();
    expect(run.error).toContain("2 file(s) could not be backed up");
    expect(run.error).toContain(`${refused}: The backup bucket refused a request: AccessDenied (HTTP 403).`);
    expect(run.error).toContain(`${changed}: its bytes did not match its record`);
    expect(run.error).not.toContain(SECRET);
    expect(run.error).not.toContain("Maya");
    // The dump is whole and marked, and only the file that went whole is in the manifest.
    expect(standIn.keys("db/").filter((key) => key.endsWith(".ok"))).toHaveLength(1);
    const manifest = await db().selectFrom("backup_files").select(["file_key", "object_key"]).execute();
    expect(manifest.map((row) => row.file_key)).toEqual([good]);
    // A changed file's object is not left behind as if it were good.
    expect(standIn.objects.has(`files/${changed}.age`)).toBe(false);

    // The next night picks up the one the bucket refused.
    standIn.refuse = () => false;
    standIn.log = [];
    expect(await runBackup()).toMatchObject({ files_added: 1 });
    expect(standIn.writes("files/")).toEqual([`files/${refused}.age`]);
  });

  test("an entry's file that is gone from the disk, or cut short, makes the run partial; it is not a bucket refusing", async () => {
    turnOn();
    const local = new LocalStorage(config().storage.root);
    const short = await storedFile("cut short");
    writeFileSync(local.pathFor(short), "cut");
    const gone: string[] = [];
    for (let i = 0; i < 11; i += 1) gone.push(await storedFile(`gone ${i}`));
    for (const key of gone) rmSync(local.pathFor(key));
    const good = await storedFile("good");
    await db().insertInto("files").values({ key: "neverlanded04", filename: "a.m4a", content_type: "audio/mp4", byte_size: 10 }).execute();

    expect(await runBackup()).toMatchObject({ status: "partial", files_added: 1, files_failed: 12, files_skipped: 1 });
    expect(standIn.writes("files/")).toEqual([`files/${good}.age`]);
    const run = await db().selectFrom("backup_runs").selectAll().executeTakeFirstOrThrow();
    expect(run.error).toContain(`${short}: the wrong size on the server's disk`);
    expect(run.error).toContain(`${gone[0]}: missing from the server's disk`);
  });

  test("a bucket that refuses file after file fails the run instead of trying every one", async () => {
    turnOn();
    for (let i = 0; i < 12; i += 1) await storedFile(`file ${i}`);
    standIn.refuse = (key) => key.startsWith("files/");
    await expect(runBackup()).rejects.toThrow(/AccessDenied/);
    expect(standIn.log.filter((line) => line.startsWith("REFUSED files/"))).toHaveLength(10);
    const run = await db().selectFrom("backup_runs").selectAll().executeTakeFirstOrThrow();
    expect([run.status, run.files_failed]).toEqual(["failed", 10]);
  });

  test("after a partial run, old dumps are pruned but the newest fully good one is kept", async () => {
    turnOn({ BACKUP_KEEP_DAYS: "30" });
    const refused = await storedFile("refused");
    standIn.refuse = (key) => key === `files/${refused}.age`;
    const put = (key: string) => standIn.objects.set(key, { body: Buffer.from("x"), lastModified: new Date() });
    // The last fully good run was long ago; one partial run since, also old.
    const good = "db/2026-09-01T03-17-00Z";
    const olderPartial = "db/2026-10-01T03-17-00Z";
    for (const key of [`${good}.dump.age`, `${good}.ok`, `${olderPartial}.dump.age`, `${olderPartial}.ok`]) put(key);
    await db()
      .insertInto("backup_runs")
      .values([
        { status: "succeeded", started_at: new Date("2026-09-01T03:17:00Z"), finished_at: new Date("2026-09-01T03:20:00Z"), dump_key: `${good}.dump.age` },
        { status: "partial", started_at: new Date("2026-10-01T03:17:00Z"), finished_at: new Date("2026-10-01T03:20:00Z"), dump_key: `${olderPartial}.dump.age` },
      ])
      .execute();
    const result = await runBackup({ now: new Date("2026-12-03T03:17:00Z") });
    expect(result).toMatchObject({ status: "partial", dumps_pruned: 1 });
    expect(standIn.objects.has(`${good}.dump.age`)).toBe(true);
    expect(standIn.objects.has(`${olderPartial}.dump.age`)).toBe(false);
  });

  test("when the bucket refuses the dump, that is the reason given, not the pg_dump it had to stop", async () => {
    // A pg_dump still writing when the bucket refuses its first part.
    const script = path.join(scratch, "slow-pg-dump.sh");
    writeFileSync(script, "#!/bin/sh\nhead -c 9000000 /dev/zero\nexec sleep 60\n", { mode: 0o755 });
    turnOn({ BACKUP_PG_DUMP: script });
    standIn.refuse = (key) => key.startsWith("db/");
    await expect(runBackup()).rejects.toThrow(/AccessDenied/);
    const run = await db().selectFrom("backup_runs").selectAll().executeTakeFirstOrThrow();
    expect(run.error).toBe("The backup bucket refused a request: AccessDenied (HTTP 403).");
  });

  test("a failed dump records a failed run and leaves no dump in the bucket", async () => {
    turnOn({ BACKUP_PG_DUMP: "false" });
    await expect(runBackup()).rejects.toThrow(/database dump failed/);
    expect(standIn.keys("db/")).toEqual([]);
    const run = await db().selectFrom("backup_runs").selectAll().executeTakeFirstOrThrow();
    expect([run.status, run.error]).toEqual(["failed", "The database dump failed (pg_dump exited with code 1)."]);
  });

  test("a run left 'running' by a process that died is closed as interrupted", async () => {
    turnOn();
    await db().insertInto("backup_runs").values({ status: "running", started_at: new Date("2026-12-01T03:17:00Z") }).execute();
    await runBackup();
    const runs = await db().selectFrom("backup_runs").select(["status", "error"]).orderBy("id").execute();
    expect(runs).toEqual([
      { status: "failed", error: "Interrupted before it finished." },
      { status: "succeeded", error: null },
    ]);
  });

  test("nothing it logs or records carries journal text, file bytes or a key", async () => {
    turnOn();
    const refused = await storedFile(FILE_TEXT);
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" "))),
    );
    try {
      await runBackup();
      standIn.refuse = (key) => key.startsWith("db/");
      await runBackup().catch(() => undefined);
      standIn.refuse = () => false;
      turnOn({ BACKUP_PG_DUMP: "false" });
      await runBackup().catch(() => undefined);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const runs = await db().selectFrom("backup_runs").select("error").execute();
    const everything = [...lines, ...runs.map((run) => run.error ?? "")].join("\n");
    for (const secret of [SECRET, "Maya", "voice-memo-bytes", identity, "backup-access-key-id"]) expect(everything).not.toContain(secret);
    expect(refused).toBeTruthy();
  });
});

describe("stopping a run", () => {
  function hangingPgDump(): { script: string; pidFile: string } {
    const pidFile = path.join(scratch, "pg-dump.pid");
    const script = path.join(scratch, "hanging-pg-dump.sh");
    writeFileSync(script, `#!/bin/sh\necho $$ > ${pidFile}\nprintf PGDMP\nexec sleep 60\n`, { mode: 0o755 });
    return { script, pidFile };
  }
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  test("the job's signal stops pg_dump and the upload, and the run is recorded as stopped", async () => {
    const { script, pidFile } = hangingPgDump();
    turnOn({ BACKUP_PG_DUMP: script });
    const stop = new AbortController();
    const running = runBackup({ signal: stop.signal });
    running.catch(() => undefined);
    await vi.waitFor(() => expect(readFileSync(pidFile, "utf8")).toMatch(/\d+/), { timeout: 5000 });
    const started = Date.now();
    stop.abort();
    await expect(running).rejects.toThrow(/stopped by the job queue/);
    expect(Date.now() - started).toBeLessThan(5000);
    await vi.waitFor(() => expect(alive(Number(readFileSync(pidFile, "utf8")))).toBe(false), { timeout: 5000 });
    expect(standIn.keys("db/")).toEqual([]);
    const run = await db().selectFrom("backup_runs").selectAll().executeTakeFirstOrThrow();
    expect([run.status, run.error]).toEqual(["failed", "The backup was stopped by the job queue."]);
  });

  test("a run past its deadline stops", async () => {
    const { script } = hangingPgDump();
    turnOn({ BACKUP_PG_DUMP: script });
    await expect(runBackup({ deadlineMs: 500 })).rejects.toThrow(/ran past its time limit/);
  });

  test("an upload that gets no answer is given up, not waited on forever", async () => {
    turnOn();
    await storedFile("one");
    standIn.hang = (key) => key.startsWith("files/");
    const bucket = new S3BackupBucket(config().backup!, { requestTimeoutMs: 300 });
    const result = await runBackup({ bucket });
    expect(result).toMatchObject({ status: "partial", files_failed: 1 });
  });

  test("a signal stops an upload under way", async () => {
    turnOn();
    await storedFile("one");
    standIn.hang = (key) => key.startsWith("files/");
    const stop = new AbortController();
    const running = runBackup({ signal: stop.signal });
    running.catch(() => undefined);
    await vi.waitFor(() => expect(standIn.log.some((line) => line.startsWith("HANG files/"))).toBe(true), { timeout: 5000 });
    stop.abort();
    await expect(running).rejects.toThrow(/stopped by the job queue/);
  });

  test("pg_dump waits only so long for a table lock", async () => {
    turnOn();
    const holder = await getPool().connect();
    try {
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE entries IN ACCESS EXCLUSIVE MODE");
      await expect(runBackup({ lockWaitMs: 500 })).rejects.toThrow(/could not get a lock in time/);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  });

  test("a scheduled job hands its stop signal to the handler", async () => {
    const queue = new PgBossQueue(config().databaseUrl, { concurrency: 1, pollingIntervalSeconds: 0.5 });
    try {
      const seen = deferred();
      let signal: AbortSignal | undefined;
      await queue.schedule("test.scheduled-signal", "0 0 1 1 *", async (meta) => {
        signal = meta.signal;
        seen.resolve();
      });
      await queue.send("test.scheduled-signal", {});
      await seen.promise;
      expect(signal).toBeInstanceOf(AbortSignal);
    } finally {
      await queue.unschedule("test.scheduled-signal");
      await queue.stop();
    }
  });
});

describe("backup status", () => {
  test("off, then the last run, the last success and a warning after 48 hours", async () => {
    expect((await backupStatus()).enabled).toBe(false);
    turnOn();
    expect(await backupStatus()).toEqual({ enabled: true, last_run: null, last_success_at: null, overdue: false });

    const at = (iso: string) => new Date(iso);
    await db()
      .insertInto("backup_runs")
      .values([
        { status: "succeeded", started_at: at("2026-12-01T03:17:00Z"), finished_at: at("2026-12-01T03:19:00Z") },
        { status: "failed", started_at: at("2026-12-02T03:17:00Z"), finished_at: at("2026-12-02T03:18:00Z"), error: "AccessDenied" },
      ])
      .execute();

    const fresh = await backupStatus(at("2026-12-02T12:00:00Z"));
    expect(fresh).toEqual({
      enabled: true,
      last_run: { status: "failed", started_at: "2026-12-02T03:17:00.000Z", finished_at: "2026-12-02T03:18:00.000Z", files_failed: 0 },
      last_success_at: "2026-12-01T03:19:00.000Z",
      overdue: false,
    });
    expect((await backupStatus(at("2026-12-03T03:20:00Z"))).overdue).toBe(true);
  });

  test("on with no run at all: overdue once the server has been up for 48 hours", async () => {
    turnOn();
    const now = new Date("2026-12-03T12:00:00Z");
    expect((await backupStatus(now, new Date("2026-12-02T12:00:00Z"))).overdue).toBe(false);
    expect((await backupStatus(now, new Date("2026-12-01T11:00:00Z"))).overdue).toBe(true);
  });

  test("a run left running past its deadline shows as stopped", async () => {
    turnOn();
    const at = (iso: string) => new Date(iso);
    await db().insertInto("backup_runs").values({ status: "running", started_at: at("2026-12-01T03:17:00Z") }).execute();
    const stale = await backupStatus(at("2026-12-02T03:17:00Z"));
    expect(stale.last_run).toEqual({ status: "failed", started_at: "2026-12-01T03:17:00.000Z", finished_at: null, files_failed: 0 });
    expect((await backupStatus(at("2026-12-01T04:17:00Z"))).last_run?.status).toBe("running");
  });

  test("a partial run shows as partial, with its count, and does not count as fully good", async () => {
    turnOn();
    const at = (iso: string) => new Date(iso);
    await db()
      .insertInto("backup_runs")
      .values({ status: "partial", started_at: at("2026-12-02T03:17:00Z"), finished_at: at("2026-12-02T03:20:00Z"), files_failed: 2, dump_key: "db/x.dump.age" })
      .execute();
    expect(await backupStatus(at("2026-12-02T12:00:00Z"))).toEqual({
      enabled: true,
      last_run: { status: "partial", started_at: "2026-12-02T03:17:00.000Z", finished_at: "2026-12-02T03:20:00.000Z", files_failed: 2 },
      last_success_at: null,
      overdue: false,
    });
  });

  test("the status route carries it", async () => {
    turnOn();
    await db().insertInto("backup_runs").values({ status: "succeeded", started_at: new Date(), finished_at: new Date() }).execute();
    const api = await client();
    await api.signIn(await createOwner());
    const status = (await api.get("/api/status")).json;
    expect(status.backup).toMatchObject({ enabled: true, overdue: false, last_run: { status: "succeeded" } });
    expect(JSON.stringify(status.backup)).not.toContain(SECRET);
  });
});

describe("restore", () => {
  const TARGET = "second_self_backups_restore_target";
  const admin = () => new pg.Client({ connectionString: config().databaseUrl.replace(/\/([^/?]+)(\?|$)/, "/postgres$2") });
  const targetUrl = () => config().databaseUrl.replace(/\/([^/?]+)(\?|$)/, `/${TARGET}$2`);

  async function freshTarget(): Promise<void> {
    const client = admin();
    await client.connect();
    await client.query(`DROP DATABASE IF EXISTS ${TARGET}`);
    await client.query(`CREATE DATABASE ${TARGET}`);
    await client.end();
  }

  afterAll(async () => {
    const client = admin();
    await client.connect();
    await client.query(`DROP DATABASE IF EXISTS ${TARGET}`);
    await client.end();
  });

  function bucket(): S3BackupBucket {
    return new S3BackupBucket(config().backup!);
  }

  test("round trip: the newest dump into an empty database and every file into a storage folder", async () => {
    turnOn();
    const key = await storedFile(FILE_TEXT);
    const other = await storedFile("another one");
    await runBackup();
    await freshTarget();
    const identityFile = path.join(scratch, "identity.txt");
    writeFileSync(identityFile, `# created: 2026-12-03T00:00:00Z\n# public key: ${recipient}\n${identity}\n`);
    const root = path.join(scratch, "restored");

    const result = await restoreBackup({ bucket: bucket(), identityFile, databaseUrl: targetUrl(), storageRoot: root });
    expect(result.files).toBe(2);

    const restored = new pg.Pool({ connectionString: targetUrl() });
    try {
      for (const table of ["entries", "assets", "files"]) {
        const original = (await getPool().query(`SELECT * FROM ${table} ORDER BY id`)).rows;
        const copy = (await restored.query(`SELECT * FROM ${table} ORDER BY id`)).rows;
        expect(copy).toEqual(original);
      }
      expect((await restored.query("SELECT body FROM assets WHERE body IS NOT NULL LIMIT 1")).rows[0].body).toBe(JOURNAL);
    } finally {
      await restored.end();
    }
    const local = new LocalStorage(root);
    for (const fileKey of [key, other]) {
      const original = await new Promise<Buffer>(async (resolve) => {
        const chunks: Buffer[] = [];
        for await (const chunk of await storage().read(fileKey)) chunks.push(chunk as Buffer);
        resolve(Buffer.concat(chunks));
      });
      expect(readFileSync(local.pathFor(fileKey)).equals(original)).toBe(true);
    }
  });

  test("files are restored by the restored database's list, each checked; every missing or wrong one is named", async () => {
    turnOn();
    const good = await storedFile("good bytes");
    const missing = await storedFile("missing bytes");
    const swapped = await storedFile("swapped bytes");
    // An upload that never landed and never became an input: nothing to restore, and nothing wrong.
    await db().insertInto("files").values({ key: "neverlanded02", filename: "a.m4a", content_type: "audio/mp4", byte_size: 10 }).execute();
    await runBackup();
    standIn.objects.delete(`files/${missing}.age`);
    standIn.objects.set(`files/${swapped}.age`, standIn.objects.get(`files/${good}.age`)!);
    // A file the bucket holds but the restored database does not know: left out.
    standIn.objects.set("files/strangerkey01.age", standIn.objects.get(`files/${good}.age`)!);
    await freshTarget();
    const identityFile = path.join(scratch, "identity.txt");
    writeFileSync(identityFile, `${identity}\n`);
    const root = path.join(scratch, "restored");

    const failure = await restoreBackup({ bucket: bucket(), identityFile, databaseUrl: targetUrl(), storageRoot: root }).then(
      () => null,
      (error: Error) => error,
    );
    expect(failure?.message).toMatch(/2 file\(s\) could not be restored/);
    expect(failure?.message).toContain(`${missing}: not in the bucket`);
    expect(failure?.message).toContain(`${swapped}: does not match its record`);
    expect(failure?.message).not.toContain("neverlanded02");
    const local = new LocalStorage(root);
    expect(readFileSync(local.pathFor(good)).toString()).toBe("good bytes");
    for (const key of [missing, swapped, "strangerkey01"]) expect(() => readFileSync(local.pathFor(key))).toThrow();
  });

  test("--files-only carries on a restore whose files stopped part-way, by the restored database's list", async () => {
    turnOn();
    const first = await storedFile("first bytes");
    const second = await storedFile("second bytes");
    await runBackup();
    const held = standIn.objects.get(`files/${second}.age`)!;
    standIn.objects.delete(`files/${second}.age`);
    await freshTarget();
    const identityFile = path.join(scratch, "identity.txt");
    writeFileSync(identityFile, `${identity}\n`);
    const root = path.join(scratch, "restored");
    await expect(restoreBackup({ bucket: bucket(), identityFile, databaseUrl: targetUrl(), storageRoot: root })).rejects.toThrow(/not in the bucket/);

    standIn.objects.set(`files/${second}.age`, held);
    const again = await restoreBackup({ bucket: bucket(), identityFile, databaseUrl: targetUrl(), storageRoot: root, filesOnly: true });
    expect(again).toEqual({ dump: null, files: 1, present: 1 });
    const local = new LocalStorage(root);
    expect([readFileSync(local.pathFor(first)).toString(), readFileSync(local.pathFor(second)).toString()]).toEqual(["first bytes", "second bytes"]);
  });

  test("takes the newest dump that is marked complete, never an unmarked one", async () => {
    turnOn();
    await storedFile("one");
    const result = (await runBackup())!;
    standIn.objects.set("db/2099-01-01T00-00-00Z.dump.age", { body: Buffer.from("not a whole dump"), lastModified: new Date() });
    await freshTarget();
    const identityFile = path.join(scratch, "identity.txt");
    writeFileSync(identityFile, `${identity}\n`);
    const restored = await restoreBackup({ bucket: bucket(), identityFile, databaseUrl: targetUrl(), storageRoot: path.join(scratch, "r") });
    expect(restored.dump).toBe(result.dump_key);
    await freshTarget();
    await expect(
      restoreBackup({ bucket: bucket(), identityFile, databaseUrl: targetUrl(), storageRoot: path.join(scratch, "r2"), dumpKey: "db/2099-01-01T00-00-00Z.dump.age" }),
    ).rejects.toThrow(/not marked complete/);
  });

  test("refuses a database that is not empty, and changes nothing", async () => {
    turnOn();
    await storedFile("one");
    await runBackup();
    const before = (await getPool().query("SELECT count(*)::int AS n FROM entries")).rows[0].n;
    const identityFile = path.join(scratch, "identity.txt");
    writeFileSync(identityFile, `${identity}\n`);
    await expect(
      restoreBackup({ bucket: bucket(), identityFile, databaseUrl: config().databaseUrl, storageRoot: path.join(scratch, "r") }),
    ).rejects.toThrow(/not empty/);
    expect((await getPool().query("SELECT count(*)::int AS n FROM entries")).rows[0].n).toBe(before);
  });

  test("a wrong identity fails plainly and restores nothing", async () => {
    turnOn();
    await runBackup();
    await freshTarget();
    const identityFile = path.join(scratch, "identity.txt");
    writeFileSync(identityFile, `${await age.generateIdentity()}\n`);
    await expect(restoreBackup({ bucket: bucket(), identityFile, databaseUrl: targetUrl(), storageRoot: path.join(scratch, "r") })).rejects.toThrow(
      /identity/i,
    );
    const target = new pg.Client({ connectionString: targetUrl() });
    await target.connect();
    const tables = (await target.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema')")).rows[0].n;
    await target.end();
    expect(tables).toBe(0);
  });
});

describe("age streams", () => {
  test("encrypt and decrypt a stream larger than one chunk, piece by piece", async () => {
    const big = Buffer.alloc(3 * 64 * 1024 + 123, 7);
    const encrypted: Buffer[] = [];
    for await (const chunk of await encryptStream(Readable.from([big.subarray(0, 1000), big.subarray(1000)]), recipient)) encrypted.push(Buffer.from(chunk));
    const out: Buffer[] = [];
    for await (const chunk of await decryptStream(Readable.from(encrypted), identity)) out.push(Buffer.from(chunk));
    expect(Buffer.concat(out).equals(big)).toBe(true);
  });
});

describe("pg_dump and pg_restore reach the server node-pg reaches", () => {
  const saved: Record<string, string | undefined> = {};
  const set = (values: Record<string, string>) => {
    for (const [key, value] of Object.entries(values)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
  };
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("a port, host or password set only in the shell", () => {
    set({ PGPORT: "5433", PGPASSWORD: "from-the-shell" });
    const url = "postgres://someone@/journal?host=/tmp";
    const env = libpqEnvironment(url);
    const client = new pg.Client({ connectionString: url });
    expect([env.PGHOST, env.PGPORT, env.PGUSER, env.PGDATABASE, env.PGPASSWORD]).toEqual([client.host, String(client.port), client.user, client.database, "from-the-shell"]);
    expect(env.PGPORT).toBe("5433");
  });

  test("TLS: node-pg verifies the server for require, so pg_dump does too; none means none", () => {
    expect(libpqEnvironment("postgresql://u:p@db.example.test/x?sslmode=require")).toMatchObject({ PGSSLMODE: "verify-full", PGSSLROOTCERT: "system" });
    expect(libpqEnvironment("postgresql://u:p@db.example.test/x?sslmode=no-verify")).toMatchObject({ PGSSLMODE: "require" });
    expect(libpqEnvironment("postgresql://u:p@db.example.test/x").PGSSLMODE).toBe("disable");
  });
});
