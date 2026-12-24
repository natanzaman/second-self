import { BACKUP_JOB, runBackup } from "./backup";
import { config } from "./config";
import { closeDb } from "./db";
import { migrate } from "./db/migrate";
import { REMINDERS_JOB, fireDueReminders, fireTrackNudges } from "./domain/reminder-engine";
import { syncRulebooks } from "./domain/rulebooks";
import { UPLOAD_CLEANUP_CRON, UPLOAD_CLEANUP_JOB, sweepAbandonedUploads } from "./domain/upload-cleanup";
import { VENDOR_CLEANUP_CRON, VENDOR_CLEANUP_JOB, sweepVendorTranscripts } from "./domain/vendor-transcripts";
import { importHandlers } from "./imports/jobs";
import { readingHandlers, watchReading } from "./imports/reading";
import { pipelineHandlers, setQueue } from "./pipeline";
import { monthlyLimitUsd } from "./pipeline/budget";
import { PgBossQueue } from "./pipeline/queue";
import { STUCK_SWEEP_CRON, STUCK_SWEEP_JOB, sweepStuckEntries } from "./pipeline/sweep";

// What every process does before it can work: bring the schema and rulebooks
// up to date, and connect the job queue.

export async function boot(options: { work: boolean }): Promise<PgBossQueue> {
  const settings = config();
  // A mistyped budget refuses to start rather than spending without a ceiling.
  monthlyLimitUsd();
  // In production, migrations are a deliberate step (`npm run migrate`).
  if (settings.env !== "production" || process.env.MIGRATE_ON_BOOT === "true") await migrate();
  await syncRulebooks();

  const queue = new PgBossQueue(settings.databaseUrl, { concurrency: settings.jobConcurrency });
  setQueue(queue);
  if (options.work) {
    watchReading();
    await queue.work({ ...pipelineHandlers(), ...importHandlers(), ...readingHandlers() });
    // Every minute: send the reminders that have come due, nudge the unanswered ones, and the tracks whose nudge time has come.
    await queue.schedule(REMINDERS_JOB, "* * * * *", async () => {
      await fireDueReminders();
      await fireTrackNudges();
    });
    // Every fifteen minutes: delete at the speech service any transcript a job could not.
    await queue.schedule(VENDOR_CLEANUP_JOB, VENDOR_CLEANUP_CRON, () => sweepVendorTranscripts());
    // Every hour: clear away uploads that can never become an entry (never their landed bytes), and the zips of imports that are done with.
    await queue.schedule(UPLOAD_CLEANUP_JOB, UPLOAD_CLEANUP_CRON, () => sweepAbandonedUploads());
    // Every fifteen minutes: mark failed any entry whose job is gone, so it can be tried again. Feed the imports being read.
    await queue.schedule(STUCK_SWEEP_JOB, STUCK_SWEEP_CRON, () => sweepStuckEntries());
    // Nightly, when backups are set up: an encrypted database dump and every new file, to the owner's bucket.
    if (settings.backup) await queue.schedule(BACKUP_JOB, settings.backup.cron, ({ signal }) => runBackup({ signal }));
    else await queue.unschedule(BACKUP_JOB);
  }
  return queue;
}

export async function shutdown(queue: PgBossQueue): Promise<void> {
  await queue.stop().catch(() => undefined);
  await closeDb().catch(() => undefined);
}
