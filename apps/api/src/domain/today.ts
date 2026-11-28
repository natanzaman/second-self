import type { Today } from "@second-self/shared";
import { sql } from "kysely";
import { db, type Db } from "../db";
import type { ReminderRow, SuggestionRow, TaskRow } from "../db/schema";
import { presentEvents, presentReminders, presentTasks, scheduleOrder } from "./actions";
import { accomplishmentsOn } from "./entities";
import { pendingCount, presentSuggestions } from "./suggestions";
import { dayRange } from "./time";

// The daily rhythm in one read.
//
// In the morning the plan you said or typed is waiting as schedule suggestions
// to confirm in one tap. During the day: what you accepted. In the evening:
// what your journal says got done. A "day" is a day in your own time zone.

export async function today(date: string, zone: string, conn: Db = db()): Promise<Today> {
  const { start, end } = dayRange(date, zone);

  const planned = await sql<SuggestionRow>`
    SELECT s.* FROM suggestions s JOIN entries e ON e.id = s.entry_id AND e.archived_at IS NULL
    WHERE s.status = 'pending' AND s.kind = 'schedule_block' AND s.proposal->>'date' = ${date}
    ORDER BY s.entry_id, s.id`.execute(conn);
  const suggestions = await presentSuggestions(planned.rows, conn);
  const plan: Today["plan"] = [];
  for (const suggestion of suggestions) {
    const group = plan.find((candidate) => candidate.entry_id === suggestion.entry_id);
    if (group) group.suggestions.push(suggestion);
    else plan.push({ entry_id: suggestion.entry_id!, suggestions: [suggestion] });
  }

  const schedule = (await conn.selectFrom("events").selectAll().where("date", "=", date).execute()).sort(scheduleOrder);

  // Open and due (or overdue), then open with no date, then what was done this day.
  const tasks = await sql<TaskRow>`
    SELECT * FROM tasks
    WHERE (status = 'open' AND (due_on IS NULL OR due_on <= ${date}::date))
       OR (status = 'done' AND done_at >= ${start} AND done_at < ${end})
    ORDER BY CASE WHEN status = 'done' THEN 2 WHEN due_on IS NULL THEN 1 ELSE 0 END, due_on, id`.execute(conn);

  // Due this day, plus any still waiting for an answer from an earlier day.
  const reminders = await sql<ReminderRow>`
    SELECT * FROM reminders
    WHERE (remind_at >= ${start} AND remind_at < ${end} AND status <> 'cancelled') OR status = 'sent'
    ORDER BY remind_at, id`.execute(conn);

  return {
    date,
    plan,
    schedule: await presentEvents(schedule, conn),
    tasks: await presentTasks(tasks.rows, conn),
    reminders: await presentReminders(reminders.rows, conn),
    accomplishments: await accomplishmentsOn(date, conn),
    inbox_count: await pendingCount(conn),
  };
}
