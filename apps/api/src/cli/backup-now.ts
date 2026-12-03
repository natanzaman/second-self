import { runBackup } from "../backup";
import { config } from "../config";
import { closeDb } from "../db";

// npm run backup:now (or `node apps/api/dist/backup-now.js` on the server):
// one backup run straight away, the same as the nightly job, to check the
// settings without waiting for the night.

if (!config().backup) {
  console.error("Backups are off: set the BACKUP_ settings first (see Backups in apps/api/README.md).");
  process.exit(1);
}
try {
  const result = await runBackup();
  if (!result) console.log("Another backup is running; nothing done.");
} catch {
  // runBackup has already said what went wrong, in words safe to show.
  process.exitCode = 1;
} finally {
  await closeDb();
}
