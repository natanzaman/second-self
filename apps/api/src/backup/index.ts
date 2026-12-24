import { BACKUP_OVERDUE_HOURS, type BackupStatus } from "@second-self/shared";
import { sql } from "kysely";
import { PassThrough, Readable } from "node:stream";
import { config, type BackupSettings } from "../config";
import { db, getPool } from "../db";
import { storage } from "../storage";
import { encryptStream } from "./age";
import { S3BackupBucket, type BackupBucket } from "./bucket";
import { markerKey } from "./marker";
import { dumpDatabase } from "./postgres";

export { decryptStream, encryptStream, identitiesIn } from "./age";
export { S3BackupBucket, type BackupBucket } from "./bucket";
export { markerKey } from "./marker";
export { restoreBackup } from "./restore";

// Nightly backups to a bucket the owner controls (any S3-compatible store; he
// uses Cloudflare R2). Each run, in order:
//
// 1. a full dump of the database (pg_dump, custom format) under db/<time>.dump.age,
//    then db/<time>.ok once pg_dump has exited cleanly: only a marked dump is
//    whole, and only marked dumps are restored or counted as kept;
// 2. every stored file not yet in this bucket under files/<key>.age. Files
//    never change, so a file once uploaded is done for good; backup_files
//    records it, written only after its object is whole in the bucket;
//    An import's zip is left out: it goes once its entries are saved;
// 3. marked dumps older than BACKUP_KEEP_DAYS are deleted, and unmarked ones
//    (a run that died mid-dump) once a day old. Files never are.
//
// Everything is encrypted with age to the owner's public key before it leaves
// the server, and streamed: no dump or file is ever held in memory or written
// to disk here. The server cannot read its own backups; only the owner's
// identity file, kept off the server, can.
//
// A run records itself in backup_runs. Its error is a plain sentence or an
// error's name: never journal text, file bytes, a key or pg_dump's own output.

export const BACKUP_JOB = "backup.nightly";

/**
 * A run stops itself after this long: an hour inside the job's expiry
 * (expireInSeconds in src/pipeline/queue.ts), so it ends before the queue
 * hands the job to a retry. A run still marked running after this (and a
 * little more) died without saying so, and the status says it stopped.
 */
export const BACKUP_DEADLINE_MS = 11 * 60 * 60 * 1000;
const STALE_RUN_MS = BACKUP_DEADLINE_MS + 10 * 60 * 1000;
/** How long pg_dump waits for a table another session holds before it gives up. */
const LOCK_WAIT_MS = 5 * 60 * 1000;

/** One run at a time, whatever starts it. */
const LOCK = 727275;
const PAGE = 100;

export interface Progress {
  bytes: number;
  files_added: number;
  /** Files that could not be backed up this run: they go again next time. */
  files_failed: number;
  /** Files no entry has yet whose upload had not fully landed: they wait for a later run. */
  files_skipped: number;
  dumps_pruned: number;
}

export interface BackupResult extends Progress {
  id: number;
  /** partial: the dump is whole and marked, but some files could not be backed up. */
  status: "succeeded" | "partial";
  dump_key: string;
}

/** After this many files in a row fail, the bucket is taken to be refusing everything, and the run fails. */
const MAX_FAILURES_IN_A_ROW = 10;
/** How many failed files a partial run names in its error. */
const NAMED_FAILURES = 5;

/** db/2026-12-03T03-17-00Z.dump.age: sortable, and the time it was taken is in the name. */
function dumpKey(at: Date): string {
  return `db/${at.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/:/g, "-")}.dump.age`;
}

function dumpTime(key: string): number | null {
  const match = key.match(/^db\/(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)Z\.dump\.age$/);
  if (!match) return null;
  const time = Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}Z`);
  return Number.isNaN(time) ? null : time;
}

/**
 * Runs one backup now. Null when backups are off, or when another run holds
 * the lock. Throws (after recording the failure) when the run fails, so the
 * job queue retries it; what was already uploaded stays recorded, and the
 * retry carries on from there.
 */
export async function runBackup(
  options: {
    bucket?: BackupBucket;
    now?: Date;
    /** The job's own signal: aborted when the queue gives up on it. */
    signal?: AbortSignal;
    deadlineMs?: number;
    lockWaitMs?: number;
  } = {},
): Promise<BackupResult | null> {
  const settings = config().backup;
  if (!settings) return null;
  const bucket = options.bucket ?? new S3BackupBucket(settings);
  // One signal stops the run, whichever comes first: the lock's connection
  // lost, the job queue giving up on the job, or the run's own deadline.
  const stop = new AbortController();
  const stopWith = (message: string) => () => stop.abort(new PlainError(message));
  const onJobStop = stopWith("The backup was stopped by the job queue.");
  if (options.signal?.aborted) onJobStop();
  options.signal?.addEventListener("abort", onJobStop, { once: true });
  const deadline = setTimeout(stopWith("The backup ran past its time limit and stopped."), options.deadlineMs ?? BACKUP_DEADLINE_MS);
  // The same care as the pipeline's entry lock (withEntryLock in src/pipeline/chain.ts):
  // a checked-out client with no listener takes the whole process down when its
  // connection drops, and the lock goes with that connection, so the run stops.
  const lock = await getPool().connect();
  let lost = false;
  const onError = () => {
    lost = true;
    stopWith("The backup lost its database connection and stopped.")();
  };
  lock.on("error", onError);
  let held = false;
  try {
    held = (await lock.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [LOCK])).rows[0]!.ok;
    if (!held) {
      console.info("backup: another run is under way; this one stops");
      return null;
    }
    return await run(settings, bucket, options.now ?? new Date(), stop.signal, options.lockWaitMs ?? LOCK_WAIT_MS);
  } finally {
    clearTimeout(deadline);
    options.signal?.removeEventListener("abort", onJobStop);
    let healthy = !lost;
    // If the unlock itself fails, drop the connection: closing it releases the lock.
    if (held && healthy) healthy = await lock.query("SELECT pg_advisory_unlock($1)", [LOCK]).then(() => true, () => false);
    lock.off("error", onError);
    lock.release(!healthy);
  }
}

/** An error whose message is already plain and safe to store and show. */
export class PlainError extends Error {}

function throwIfStopped(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw signal.reason instanceof PlainError ? signal.reason : new PlainError("The backup was stopped.");
}

async function run(settings: BackupSettings, bucket: BackupBucket, now: Date, signal: AbortSignal, lockWaitMs: number): Promise<BackupResult> {
  // Holding the lock, any run still marked running belongs to a process that died.
  await db()
    .updateTable("backup_runs")
    .set({ status: "failed", finished_at: new Date(), error: "Interrupted before it finished." })
    .where("status", "=", "running")
    .execute();
  const { id } = await db().insertInto("backup_runs").values({ started_at: now }).returning("id").executeTakeFirstOrThrow();
  const progress: Progress = { bytes: 0, files_added: 0, files_failed: 0, files_skipped: 0, dumps_pruned: 0 };
  const failures: string[] = [];
  console.info(`backup: run ${id} started`);

  try {
    const key = dumpKey(now);
    progress.bytes += await uploadDump(settings, bucket, key, signal, lockWaitMs);
    throwIfStopped(signal);
    await bucket.upload(markerKey(key), Readable.from([Buffer.from(`${JSON.stringify({ dump: key, bytes: progress.bytes })}\n`)]), signal);
    await db().updateTable("backup_runs").set({ dump_key: key, bytes: progress.bytes }).where("id", "=", id).execute();

    await uploadFiles(settings, bucket, id, progress, failures, signal);
    throwIfStopped(signal);
    // The dump is whole either way, so a partial run prunes too (keeping the newest fully good dump).
    progress.dumps_pruned = await pruneDumps(bucket, key, now, settings.keepDays, await newestSucceededDump(), signal);

    const status = progress.files_failed > 0 ? "partial" : "succeeded";
    const error = status === "partial" ? describeFailures(progress.files_failed, failures) : null;
    await db()
      .updateTable("backup_runs")
      .set({ status, finished_at: new Date(), error, ...progress })
      .where("id", "=", id)
      .execute();
    const summary = `${progress.files_added} new file(s), ${progress.files_failed} failed, ${progress.files_skipped} not yet landed, ${progress.bytes} bytes, ${progress.dumps_pruned} old dump(s) deleted`;
    if (status === "partial") console.warn(`backup: run ${id} partly done: ${summary}`);
    else console.info(`backup: run ${id} succeeded: ${summary}`);
    return { id, status, dump_key: key, ...progress };
  } catch (error) {
    // A stopped run says why it was stopped, not what the stop broke.
    const message = signal.aborted ? plainError(signal.reason) : plainError(error);
    await db()
      .updateTable("backup_runs")
      .set({ status: "failed", finished_at: new Date(), error: message, ...progress })
      .where("id", "=", id)
      .execute();
    console.error(`backup: run ${id} failed: ${message}`);
    throw new Error(message);
  }
}

/** Storage keys are random ids, so naming them says nothing of the journal. */
function describeFailures(count: number, failures: string[]): string {
  const named = failures.slice(0, NAMED_FAILURES).join("; ");
  return `${count} file(s) could not be backed up and will be tried again: ${named}${count > NAMED_FAILURES ? `; and ${count - NAMED_FAILURES} more` : ""}.`;
}

async function newestSucceededDump(): Promise<string | null> {
  const row = await db()
    .selectFrom("backup_runs")
    .select("dump_key")
    .where("status", "=", "succeeded")
    .where("dump_key", "is not", null)
    .orderBy("started_at", "desc")
    .limit(1)
    .executeTakeFirst();
  return row?.dump_key ?? null;
}

/** Streams pg_dump through age into the bucket. A dump that did not finish cleanly is removed again. */
async function uploadDump(settings: BackupSettings, bucket: BackupBucket, key: string, signal: AbortSignal, lockWaitMs: number): Promise<number> {
  const dump = dumpDatabase(config().databaseUrl, settings.pgDump, lockWaitMs);
  const stopDump = () => dump.stop();
  signal.addEventListener("abort", stopDump, { once: true });
  const uploading = encryptStream(dump.stream, settings.recipient)
    .then((encrypted) => bucket.upload(key, encrypted, signal))
    .catch((error: unknown) => {
      // Nothing reads pg_dump's output any more: stop it, or it waits forever.
      dump.stop();
      throw error;
    });
  // Wait for both: an upload that finishes after pg_dump failed is still removed.
  const [upload, finished] = await Promise.allSettled([uploading, dump.finished]);
  signal.removeEventListener("abort", stopDump);
  if (upload.status === "fulfilled" && finished.status === "fulfilled") return upload.value;
  await bucket.remove(key).catch(() => undefined);
  throwIfStopped(signal);
  // When the upload failed, pg_dump was stopped on purpose: the upload's error is the reason.
  throw upload.status === "rejected" ? upload.reason : (finished as PromiseRejectedResult).reason;
}

async function uploadFiles(settings: BackupSettings, bucket: BackupBucket, runId: number, progress: Progress, failures: string[], signal: AbortSignal): Promise<void> {
  await forgetMissingObjects(bucket, signal);
  let after = 0;
  let inARow = 0;
  for (;;) {
    const rows = await db()
      .selectFrom("files")
      .select(["id", "key", "byte_size", "asset_id"])
      .where("id", ">", after)
      .where("role", "<>", "import_zip")
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("backup_files")
              .select("file_key")
              .whereRef("backup_files.file_key", "=", "files.key")
              .where("backup_files.endpoint", "=", bucket.endpoint)
              .where("backup_files.bucket", "=", bucket.name),
          ),
        ),
      )
      .orderBy("id")
      .limit(PAGE)
      .execute();
    if (rows.length === 0) return;
    for (const row of rows) {
      throwIfStopped(signal);
      after = row.id;
      const size = Number(row.byte_size);
      try {
        // Only bytes that fully landed: an upload still under way waits for a later night.
        const landed = await storage().statStrict(row.key);
        if (!landed || landed.size !== size) {
          if (row.asset_id === null) {
            progress.files_skipped += 1;
            continue;
          }
          // An entry has this file, so its bytes were whole once: the owner must hear of it.
          // Not counted in a row: this says nothing about the bucket.
          const where = storage().name === "local" ? "on the server's disk" : "in the file bucket";
          const reason = landed ? `the wrong size ${where}` : `missing ${where.replace(/^(on|in)/, "from")}`;
          progress.files_failed += 1;
          failures.push(`${row.key}: ${reason}`);
          console.warn(`backup: file ${row.id} could not be backed up: ${reason}`);
          continue;
        }
        const objectKey = `files/${row.key}.age`;
        const written = await uploadFile(settings, bucket, row.key, objectKey, size, signal);
        await db()
          .insertInto("backup_files")
          .values({ endpoint: bucket.endpoint, bucket: bucket.name, file_key: row.key, object_key: objectKey, plain_size: size, encrypted_size: written, run_id: runId })
          .onConflict((conflict) => conflict.columns(["endpoint", "bucket", "file_key"]).doNothing())
          .execute();
        progress.files_added += 1;
        progress.bytes += written;
        inARow = 0;
      } catch (error) {
        throwIfStopped(signal);
        progress.files_failed += 1;
        inARow += 1;
        const reason = plainError(error);
        failures.push(`${row.key}: ${reason}`);
        console.warn(`backup: file ${row.id} could not be backed up: ${reason}`);
        if (inARow >= MAX_FAILURES_IN_A_ROW) throw new PlainError(`${inARow} files in a row could not be backed up; the last: ${reason}`);
      }
    }
    await db().updateTable("backup_runs").set(progress).where("id", "=", runId).execute();
  }
}

/** The file's bytes changed between the check and the read: what was uploaded is not what the record says. */
class FileChanged extends PlainError {
  constructor() {
    super("its bytes did not match its record");
  }
}

/** Uploads one file, encrypted, and checks that what was read is what the record says. */
async function uploadFile(settings: BackupSettings, bucket: BackupBucket, key: string, objectKey: string, size: number, signal: AbortSignal): Promise<number> {
  const source = await storage().read(key);
  let plain = 0;
  const counted = new PassThrough();
  counted.on("data", (chunk: Buffer) => (plain += chunk.length));
  source.on("error", (error) => counted.destroy(error));
  source.pipe(counted);
  let written: number;
  try {
    written = await bucket.upload(objectKey, await encryptStream(counted, settings.recipient), signal);
  } catch (error) {
    source.destroy();
    counted.destroy();
    throw error;
  }
  if (plain !== size) {
    // Not left in the bucket as if it were the file (a bucket lock may refuse; the manifest still says nothing).
    await bucket.remove(objectKey).catch(() => undefined);
    throw new FileChanged();
  }
  return written;
}

/**
 * The manifest says what was uploaded, not what is still there: an object
 * deleted from the bucket (by hand, by a lifecycle rule) would otherwise never
 * go again. So each run lists files/ and forgets the rows whose object is gone.
 */
async function forgetMissingObjects(bucket: BackupBucket, signal: AbortSignal): Promise<void> {
  const present = new Set((await bucket.list("files/", signal)).map((object) => object.key));
  let after = "";
  let forgotten = 0;
  for (;;) {
    const rows = await db()
      .selectFrom("backup_files")
      .select(["file_key", "object_key"])
      .where("endpoint", "=", bucket.endpoint)
      .where("bucket", "=", bucket.name)
      .where("file_key", ">", after)
      .orderBy("file_key")
      .limit(1000)
      .execute();
    if (rows.length === 0) break;
    after = rows.at(-1)!.file_key;
    const gone = rows.filter((row) => !present.has(row.object_key)).map((row) => row.file_key);
    if (gone.length === 0) continue;
    await db().deleteFrom("backup_files").where("endpoint", "=", bucket.endpoint).where("bucket", "=", bucket.name).where("file_key", "in", gone).execute();
    forgotten += gone.length;
  }
  if (forgotten > 0) console.warn(`backup: ${forgotten} file(s) were missing from the bucket and will be uploaded again`);
}

/** An unmarked dump this old belongs to a run that died; a running one would have its marker by now. */
const UNMARKED_DAYS = 1;

/**
 * Deletes marked dumps older than `keepDays` (each dump before its marker),
 * unmarked dumps older than a day, and never the dump just made, the newest
 * dump of a fully succeeded run (`keep`, however old: after a run of partial
 * nights it is the last one with every file), or anything outside db/.
 */
async function pruneDumps(bucket: BackupBucket, current: string, now: Date, keepDays: number, keep: string | null, signal: AbortSignal): Promise<number> {
  const day = 24 * 60 * 60 * 1000;
  // Pruning only tidies: a bucket lock that refuses a delete (or any other
  // trouble here) is logged, and the run, whose backup is already whole, stands.
  let objects: { key: string }[];
  try {
    objects = await bucket.list("db/", signal);
  } catch (error) {
    throwIfStopped(signal);
    console.warn(`backup: could not list old dumps to delete: ${plainError(error)}`);
    return 0;
  }
  const present = new Set(objects.map((object) => object.key));
  let pruned = 0;
  for (const object of objects) {
    if (object.key === current || object.key === keep || !object.key.endsWith(".dump.age")) continue;
    const time = dumpTime(object.key);
    if (time === null) continue;
    const marked = present.has(markerKey(object.key));
    if (time >= now.getTime() - (marked ? keepDays : UNMARKED_DAYS) * day) continue;
    try {
      await bucket.remove(object.key, signal);
      pruned += 1;
      if (marked) await bucket.remove(markerKey(object.key), signal);
    } catch (error) {
      throwIfStopped(signal);
      console.warn(`backup: could not delete the old dump ${object.key}: ${plainError(error)}`);
    }
  }
  return pruned;
}

/** A sentence safe to store and show: the bucket's error code, or our own plain words. */
function plainError(error: unknown): string {
  const failure = error as Error & { $metadata?: { httpStatusCode?: number }; code?: string };
  if (error instanceof PlainError || failure?.message?.startsWith("The database dump failed")) return failure.message;
  if (failure?.$metadata) return `The backup bucket refused a request: ${failure.name}${failure.$metadata.httpStatusCode ? ` (HTTP ${failure.$metadata.httpStatusCode})` : ""}.`;
  if (failure?.code) return `The backup stopped on ${failure.name ?? "an error"} (${failure.code}).`;
  return `The backup stopped on ${failure?.name ?? "an error"}.`;
}

/** When this process started: with backups on and no run at all, overdue counts from here. */
const PROCESS_STARTED = new Date();

/** The last backup, for the status screen. */
export async function backupStatus(now: Date = new Date(), startedAt: Date = PROCESS_STARTED): Promise<BackupStatus> {
  if (!config().backup) return { enabled: false, last_run: null, last_success_at: null, overdue: false };
  const last = await db()
    .selectFrom("backup_runs")
    .select(["status", "started_at", "finished_at", "files_failed"])
    .orderBy("started_at", "desc")
    .orderBy("id", "desc")
    .executeTakeFirst();
  const finished = (statuses: ("succeeded" | "partial")[]) =>
    db().selectFrom("backup_runs").select(sql<Date | null>`max(finished_at)`.as("at")).where("status", "in", statuses).executeTakeFirst();
  const success = await finished(["succeeded"]);
  // A partial run's dump is whole: the journal's records are safe, so it is not overdue.
  const dumped = await finished(["succeeded", "partial"]);
  const first = await db().selectFrom("backup_runs").select(sql<Date | null>`min(started_at)`.as("at")).executeTakeFirst();
  const limit = now.getTime() - BACKUP_OVERDUE_HOURS * 60 * 60 * 1000;
  const lastSuccess = success?.at ? new Date(success.at) : null;
  const lastDump = dumped?.at ? new Date(dumped.at) : null;
  // Overdue: the last whole dump is too old; or none has been made though runs
  // began long enough ago; or there has been no run at all while this server
  // has been up that long (a schedule that never fires). The server's own
  // start is used rather than a stored "first turned on" time: a deploy
  // restarts it, but a backup that never runs still shows within two days.
  const since = first?.at ? new Date(first.at) : startedAt;
  const overdue = lastDump ? lastDump.getTime() < limit : since.getTime() < limit;
  return {
    enabled: true,
    last_run: last
      ? {
          // A run still "running" long past its deadline died without saying so.
          status: last.status === "running" && now.getTime() - new Date(last.started_at).getTime() > STALE_RUN_MS ? "failed" : last.status,
          started_at: new Date(last.started_at).toISOString(),
          finished_at: last.finished_at ? new Date(last.finished_at).toISOString() : null,
          files_failed: last.files_failed,
        }
      : null,
    last_success_at: lastSuccess ? lastSuccess.toISOString() : null,
    overdue,
  };
}
