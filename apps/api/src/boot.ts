import { config } from "./config";
import { closeDb } from "./db";
import { migrate } from "./db/migrate";
import { REMINDERS_JOB, fireDueReminders } from "./domain/reminder-engine";
import { syncRulebooks } from "./domain/rulebooks";
import { pipelineHandlers, setQueue } from "./pipeline";
import { PgBossQueue } from "./pipeline/queue";

// What every process does before it can work: bring the schema and rulebooks
// up to date, and connect the job queue.

export async function boot(options: { work: boolean }): Promise<PgBossQueue> {
  const settings = config();
  // In production, migrations are a deliberate step (`npm run migrate`).
  if (settings.env !== "production" || process.env.MIGRATE_ON_BOOT === "true") await migrate();
  await syncRulebooks();

  const queue = new PgBossQueue(settings.databaseUrl, { concurrency: settings.jobConcurrency });
  setQueue(queue);
  if (options.work) {
    await queue.work(pipelineHandlers());
    // Every minute: send the reminders that have come due, and nudge the unanswered ones.
    await queue.schedule(REMINDERS_JOB, "* * * * *", () => fireDueReminders());
  }
  return queue;
}

export async function shutdown(queue: PgBossQueue): Promise<void> {
  await queue.stop().catch(() => undefined);
  await closeDb().catch(() => undefined);
}
