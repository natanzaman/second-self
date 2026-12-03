import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Transform, Writable, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import pg from "pg";
import { LocalStorage } from "../storage/local";
import { decryptStream, identitiesIn } from "./age";
import type { BackupBucket } from "./bucket";
import { markerKey } from "./marker";
import { restoreDatabase } from "./postgres";

// Bringing a backup back: the newest database dump (or a chosen one) into an
// empty database, and every file into a storage folder laid out the way the
// server's disk keeps them (src/storage/local.ts). Run on the owner's own
// machine, with his age identity file; the server never has that file.

export interface RestoreOptions {
  bucket: BackupBucket;
  /** The owner's age identity file, as age-keygen wrote it. */
  identityFile: string;
  /** An empty database. Anything else is refused. */
  databaseUrl: string;
  /** Where the files go: STORAGE_ROOT for the restored server. */
  storageRoot: string;
  /** A dump's key (db/...dump.age). The newest when left out. */
  dumpKey?: string;
  pgRestore?: string;
  /**
   * Only the files, into a database already restored: no emptiness check and
   * no dump. For carrying on a restore whose files stopped part-way.
   */
  filesOnly?: boolean;
  /** Progress lines. Nothing from the journal is in them. */
  log?: (line: string) => void;
}

export interface RestoreResult {
  /** The dump restored; null with filesOnly. */
  dump: string | null;
  /** Files written. */
  files: number;
  /** Files already in the storage folder, left as they were. */
  present: number;
}

export async function restoreBackup(options: RestoreOptions): Promise<RestoreResult> {
  const log = options.log ?? (() => undefined);
  const identities = identitiesIn(await readFile(options.identityFile, "utf8"));
  if (identities.length === 0) throw new Error(`${options.identityFile} holds no age identity (a line starting AGE-SECRET-KEY-).`);
  if (options.filesOnly) return { dump: null, ...(await restoreFiles(options, identities)) };

  await assertEmpty(options.databaseUrl);

  // Only a dump with its marker is whole (a run that died mid-dump leaves none).
  const keys = new Set((await options.bucket.list("db/")).map((object) => object.key));
  const dumps = [...keys].filter((key) => key.endsWith(".dump.age")).sort();
  const complete = dumps.filter((key) => keys.has(markerKey(key)));
  const dump = options.dumpKey ?? complete.at(-1);
  if (!dump) throw new Error(`The bucket ${options.bucket.name} holds no complete database dump.`);
  if (!dumps.includes(dump)) throw new Error(`The bucket ${options.bucket.name} has no dump called ${dump}.`);
  if (!complete.includes(dump)) throw new Error(`${dump} is not marked complete (no ${markerKey(dump)}): the run that made it may have stopped part-way.`);

  log(`Restoring ${dump} into the database`);
  await restoreDatabase(await open(options.bucket, dump, identities), options.databaseUrl, options.pgRestore ?? "pg_restore");

  const files = await restoreFiles(options, identities);
  return { dump, ...files };
}

interface FileRecord {
  key: string;
  byte_size: number;
  checksum: string | null;
  attached: boolean;
}

/**
 * Restores the files the restored database lists, each checked against its
 * record (length, and the MD5 checksum when it has one). Carries on past a
 * file that is missing or wrong, then fails naming every one, so nothing is
 * silently left out. Files the bucket holds that the database does not know
 * (uploaded after the dump was taken) are left out.
 */
async function restoreFiles(options: RestoreOptions, identities: string[]): Promise<Omit<RestoreResult, "dump">> {
  const log = options.log ?? (() => undefined);
  const local = new LocalStorage(path.resolve(options.storageRoot));
  const records = await fileRecords(options.databaseUrl);
  const inBucket = new Set((await options.bucket.list("files/")).map((object) => object.key));
  log(`Restoring ${records.length} file(s) into ${local.root}`);
  const problems: string[] = [];
  let written = 0;
  let present = 0;
  for (const record of records) {
    const target = local.pathFor(record.key);
    const objectKey = `files/${record.key}.age`;
    try {
      if (await stat(target).then(() => true, () => false)) {
        if (matches(record, await digest(createReadStream(target)))) present += 1;
        else problems.push(`${record.key}: already in the folder but does not match its record`);
        continue;
      }
      if (!inBucket.has(objectKey)) {
        // An upload that never became an input may never have landed: nothing was lost.
        if (record.attached) problems.push(`${record.key}: not in the bucket`);
        continue;
      }
      await mkdir(path.dirname(target), { recursive: true });
      const partial = `${target}.restoring`;
      try {
        const counted = new Counter();
        await pipeline(await open(options.bucket, objectKey, identities), counted, createWriteStream(partial));
        if (!matches(record, counted.result())) {
          problems.push(`${record.key}: does not match its record (size or checksum)`);
          await rm(partial, { force: true });
          continue;
        }
        await rename(partial, target);
      } catch (error) {
        await rm(partial, { force: true });
        throw error;
      }
      written += 1;
      if (written % 100 === 0) log(`${written} file(s) restored`);
    } catch (error) {
      problems.push(`${record.key}: ${(error as Error).message}`);
    }
  }
  log(`${written} file(s) restored, ${present} already there`);
  if (problems.length > 0) throw new RestoreIncomplete(problems);
  return { files: written, present };
}

/** Some files could not be restored. `problems` names each, one line apiece. */
export class RestoreIncomplete extends Error {
  constructor(readonly problems: string[]) {
    super(`${problems.length} file(s) could not be restored:\n${problems.join("\n")}`);
  }
}

async function fileRecords(databaseUrl: string): Promise<FileRecord[]> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ key: string; byte_size: string; checksum: string | null; attached: boolean }>(
      "SELECT key, byte_size, checksum, asset_id IS NOT NULL AS attached FROM files ORDER BY id",
    );
    return rows.map((row) => ({ ...row, byte_size: Number(row.byte_size) }));
  } finally {
    await client.end();
  }
}

function matches(record: FileRecord, actual: { size: number; md5: string }): boolean {
  return actual.size === record.byte_size && (!record.checksum || actual.md5 === record.checksum);
}

/** Counts and hashes what passes through. */
class Counter extends Transform {
  private size = 0;
  private hash = createHash("md5");
  override _transform(chunk: Buffer, _encoding: string, done: () => void): void {
    this.size += chunk.length;
    this.hash.update(chunk);
    this.push(chunk);
    done();
  }
  result(): { size: number; md5: string } {
    return { size: this.size, md5: this.hash.digest("base64") };
  }
}

async function digest(input: Readable): Promise<{ size: number; md5: string }> {
  const counter = new Counter();
  await pipeline(input, counter, new Writable({ write: (_chunk, _encoding, done) => done() }));
  return counter.result();
}

async function open(bucket: BackupBucket, key: string, identities: string[]) {
  try {
    return await decryptStream(await bucket.download(key), identities);
  } catch (error) {
    if (/no identity matched/i.test((error as Error).message)) throw new Error(`This identity cannot open ${key}: it was encrypted to a different age key.`);
    throw error;
  }
}

/** Refuses a database that holds any table, view or sequence outside Postgres's own schemas. */
async function assertEmpty(databaseUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'
          AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')`,
    );
    if (rows[0]!.count > 0) {
      throw new Error(`The target database ${client.database} is not empty (${rows[0]!.count} tables, views or sequences). Restore only into a new, empty database (createdb).`);
    }
  } finally {
    await client.end();
  }
}
