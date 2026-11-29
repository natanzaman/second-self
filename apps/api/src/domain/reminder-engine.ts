import { sql } from "kysely";
import { config } from "../config";
import { db, json } from "../db";
import { findOwner } from "../auth/users";
import type { ReminderRow, User } from "../db/schema";
import { notify, type PushMessage } from "../notify";
import { CHECK_IN_OPTIONS, REMINDER_RULES } from "./suggestions";

// Reminders that actually fire.
//
// A scheduled job calls `fireDueReminders` every minute. Each due reminder is
// sent once and marked "sent". While it goes unanswered it nudges again after
// a delay; after several notifications in a row with no answer it stops, is
// marked "converted", and a check-in appears in the inbox in its place. The
// delay and the count are the owner's own settings (users.reminder_nudge_minutes
// and users.reminder_max_nudges, set in the app), each falling back to the
// server's default in `config().reminders` when not set. There is no daily cap
// and there are no quiet hours.
//
// A change to the settings applies to nudges not yet scheduled. A reminder
// already waiting for its next nudge keeps the time that nudge was set for:
// next_nudge_at is not moved. When that time comes, the settings in effect then
// decide what happens: if it has already been sent as many times as the count
// now allows, it becomes a check-in; otherwise it nudges, and its next nudge is
// set with the new delay.
//
// A reminder becomes "sent" on time whether or not any device could be reached,
// so the app always shows what is due.

export const REMINDERS_JOB = "reminders.fire";

export interface FireReport {
  /** Reminders sent for the first time. */
  sent: number;
  /** Unanswered reminders sent again. */
  nudged: number;
  /** Reminders that stopped nudging and became a check-in. */
  converted: number;
}

type Step = { kind: "sent" | "nudged"; message: PushMessage } | { kind: "converted" } | null;

export interface ReminderPolicy {
  nudgeAfterMinutes: number;
  maxNudges: number;
}

/** The owner's settings where they have them, the server's defaults otherwise. */
export function reminderPolicy(owner: Pick<User, "reminder_nudge_minutes" | "reminder_max_nudges"> | null): ReminderPolicy {
  const defaults = config().reminders;
  return {
    nudgeAfterMinutes: owner?.reminder_nudge_minutes ?? defaults.nudgeAfterMinutes,
    maxNudges: owner?.reminder_max_nudges ?? defaults.maxNudges,
  };
}

export async function fireDueReminders(now = new Date()): Promise<FireReport> {
  // Read once per tick, so a change made in the app is picked up by the next one.
  const policy = reminderPolicy(await findOwner());
  const report: FireReport = { sent: 0, nudged: 0, converted: 0 };

  // One reminder at a time, each in its own transaction, so two workers can
  // never send the same one twice and a failure affects only that reminder.
  for (let guard = 0; guard < 1000; guard += 1) {
    const step: Step = await db()
      .transaction()
      .execute(async (tx) => {
        const due = await sql<ReminderRow>`
          SELECT * FROM reminders
          WHERE (status = 'scheduled' AND remind_at <= ${now})
             OR (status = 'sent' AND next_nudge_at IS NOT NULL AND next_nudge_at <= ${now})
          ORDER BY remind_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`.execute(tx);
        const reminder = due.rows[0];
        if (!reminder) return null;

        if (reminder.status === "sent" && reminder.sent_count >= policy.maxNudges) {
          await tx.updateTable("reminders").set({ status: "converted", next_nudge_at: null, updated_at: now }).where("id", "=", reminder.id).execute();
          // The check-in keeps the trail back to where the reminder came from.
          const source =
            reminder.suggestion_id !== null
              ? await tx.selectFrom("suggestions").select(["moment_id", "entry_id"]).where("id", "=", reminder.suggestion_id).executeTakeFirst()
              : undefined;
          await tx
            .insertInto("suggestions")
            .values({
              kind: "check_in",
              title: reminder.title,
              quote: null,
              moment_id: source?.moment_id ?? null,
              entry_id: source?.entry_id ?? null,
              reminder_id: reminder.id,
              proposal: json({ title: reminder.title, options: CHECK_IN_OPTIONS }),
              rule_version: REMINDER_RULES,
            })
            .execute();
          return { kind: "converted" };
        }

        await tx
          .updateTable("reminders")
          .set({
            status: "sent",
            sent_count: reminder.sent_count + 1,
            last_sent_at: now,
            next_nudge_at: new Date(now.getTime() + policy.nudgeAfterMinutes * 60_000),
            updated_at: now,
          })
          .where("id", "=", reminder.id)
          .execute();
        return { kind: reminder.status === "sent" ? "nudged" : "sent", message: { reminder_id: reminder.id, title: reminder.title } };
      });

    if (!step) break;
    report[step.kind] += 1;
    // Sent after the reminder's state is safely saved; a push that fails is not retried until the next nudge.
    if (step.kind !== "converted") await notify(step.message);
  }
  return report;
}
