import { sql } from "kysely";
import { config } from "../config";
import { db, json } from "../db";
import { findOwner } from "../auth/users";
import type { ReminderRow, TrackRow, User } from "../db/schema";
import { notify, type PushMessage } from "../notify";
import { CHECK_IN_OPTIONS, REMINDER_RULES } from "./suggestions";
import { addDays, localParts, zonedToUtc } from "./time";
import { presentTrack } from "./tracks";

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

// --- track nudges ---------------------------------------------------------------------
//
// A daily or weekly track with a nudge time is sent one notification at that
// time, in the owner's zone, on a day it asks something of (the track's own
// `due_today` for that day: every day for daily; a planned day, or while the
// week's count is not yet reached, for weekly) and that is not yet kept. Avoid
// tracks and goals are never nudged, nor is a paused, done or archived track,
// nor one before its start. The same per-minute job sends them.
//
// A nudge goes out within the hour after its time, and that hour may run past
// midnight: a 23:30 nudge missed at 23:30 still goes at 00:15, as the nudge of
// the day it was due (and not if that day was kept meanwhile). Later than the
// hour, it waits for the next due day. A nudge whose time came before the nudge
// time was set (`nudge_set_at`: the track made, or its time changed) is not
// sent: a time set to one just past starts the next due day. `nudged_on` holds
// the day of the last nudge, so a day gets at most one.
// The notification is the track's title, with its cue under it when it has one,
// and nothing else.

export const TRACK_NUDGE_WINDOW_MINUTES = 60;

export async function fireTrackNudges(now = new Date()): Promise<{ nudged: number }> {
  const owner = await findOwner();
  if (!owner) return { nudged: 0 };
  const zone = owner.time_zone;
  const today = localParts(now, zone).date;
  const yesterday = addDays(today, -1);
  const report = { nudged: 0 };

  /** The day whose nudge is in its hour now, if either today's or yesterday's is. */
  const dueDay = (nudgeTime: string, setAt: Date | null): string | null => {
    for (const day of [today, yesterday]) {
      const due = zonedToUtc(day, nudgeTime, zone);
      const late = now.getTime() - due.getTime();
      if (late < 0 || late >= TRACK_NUDGE_WINDOW_MINUTES * 60_000) continue;
      if (setAt && due.getTime() < setAt.getTime()) continue;
      return day;
    }
    return null;
  };

  const candidates = await db()
    .selectFrom("tracks")
    .select(["id", "nudge_time", "nudge_set_at"])
    .where("status", "=", "active")
    .where("kind", "in", ["daily", "weekly"])
    .where("nudge_time", "is not", null)
    .where("started_on", "<=", today)
    .where((eb) => eb.or([eb("nudged_on", "is", null), eb("nudged_on", "<", today)]))
    .orderBy("id")
    .execute();

  for (const candidate of candidates) {
    if (!dueDay(candidate.nudge_time!, candidate.nudge_set_at)) continue;
    // Each in its own transaction with the row locked, so two workers never nudge the same day twice.
    const message: PushMessage | null = await db()
      .transaction()
      .execute(async (tx) => {
        const locked = await sql<TrackRow>`SELECT * FROM tracks WHERE id = ${candidate.id} FOR UPDATE SKIP LOCKED`.execute(tx);
        const row = locked.rows[0];
        if (!row || row.status !== "active" || !row.nudge_time) return null;
        const day = dueDay(row.nudge_time, row.nudge_set_at);
        if (!day || (row.nudged_on !== null && row.nudged_on >= day)) return null;
        // The stats as of the day it was due: due that day, and not kept that day.
        const { stats } = await presentTrack(row, day, tx);
        if (!stats.due_today || stats.kind === "goal" || stats.kind === "avoid" || stats.today_state === "kept") return null;
        await tx.updateTable("tracks").set({ nudged_on: day }).where("id", "=", row.id).execute();
        return { track_id: row.id, title: row.title, ...(row.cue ? { body: row.cue } : {}), url: `/tracks/${row.id}` };
      });
    if (!message) continue;
    report.nudged += 1;
    // Sent after the day is marked nudged; a push that fails is not tried again that day.
    await notify(message);
  }
  return report;
}
