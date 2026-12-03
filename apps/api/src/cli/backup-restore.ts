import path from "node:path";
import { parseArgs } from "node:util";
import { restoreBackup, S3BackupBucket } from "../backup";
import { backupBucketSettings, localDatabaseUrl } from "../config";

// Brings a backup back, on the owner's own machine:
//
//   npm run backup:restore -- --identity ~/keys/second-self-backup.txt \
//     --to-database postgres:///second_self_restored --to-storage ./restored-storage
//
// Reads the bucket from BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET,
// BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY (and BACKUP_S3_REGION),
// takes the newest database dump (or --dump db/<time>.dump.age), decrypts it
// with the age identity and restores it into the database named, which must
// exist and be empty (createdb). Then every file goes into --to-storage, laid
// out as STORAGE_ROOT expects, by the restored database's list of files, each
// checked against its record. Every file that is missing or wrong is named and
// the command exits non-zero. To carry on after that (or after any stop during
// the files), run it again with --files-only: it skips the database and
// restores the files the restored database lists; files already there and
// whole are left alone.
//
// pg_restore must be at least as new as the server the dump came from
// (Render runs Postgres 17); --pg-restore takes its path.

const { values } = parseArgs({
  options: {
    identity: { type: "string" },
    "to-database": { type: "string" },
    "to-storage": { type: "string" },
    dump: { type: "string" },
    "pg-restore": { type: "string" },
    "files-only": { type: "boolean", default: false },
  },
});

const here = process.env.INIT_CWD || process.cwd();
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

if (!values.identity || !values["to-database"] || !values["to-storage"]) {
  fail("Give --identity <age identity file>, --to-database <url of an empty database> and --to-storage <folder>.");
}

let settings;
try {
  settings = backupBucketSettings(process.env);
} catch (error) {
  fail((error as Error).message);
}
if (!settings) fail("Set BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY in this shell first.");

try {
  const result = await restoreBackup({
    bucket: new S3BackupBucket(settings!),
    identityFile: path.resolve(here, values.identity!),
    databaseUrl: localDatabaseUrl(values["to-database"]!),
    storageRoot: path.resolve(here, values["to-storage"]!),
    dumpKey: values.dump,
    pgRestore: values["pg-restore"],
    filesOnly: values["files-only"],
    log: (line) => console.log(line),
  });
  console.log(result.dump ? `Restored ${result.dump} and ${result.files} file(s).` : `Restored ${result.files} file(s).`);
} catch (error) {
  fail(`Restore stopped: ${(error as Error).message}`);
}
