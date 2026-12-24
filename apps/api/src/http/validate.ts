import type { ZodType } from "zod";
import { invalid, notFound } from "../errors";

// Reading a request body against the shared contract. What is wrong is said in
// a sentence the owner can read, never in a validator's own words.

export const CLIENT_UID_SENTENCE = "The id of this save has to be plain text, at most 200 characters.";

const SENTENCES: Record<string, string> = {
  client_uid: CLIENT_UID_SENTENCE,
  title: "Give it a title.",
  name: "Give it a name.",
  notes: "Notes are plain text.",
  due_on: "Write the due date as a day, like 2026-11-30.",
  date: "Write the day like 2026-11-30.",
  remind_at: "Give the reminder a date and time.",
  start_time: "Write times like 09:30.",
  end_time: "Write times like 09:30.",
  part_of_day: "Choose morning, afternoon or evening.",
  first_step: "The first step is a short line of text.",
  time_zone: "That is not a time zone.",
  account: "Nothing to change.",
  reminder_nudge_minutes: "Nudge again after somewhere from 5 minutes to 24 hours, in whole minutes.",
  reminder_max_nudges: "Stop after somewhere from 1 to 10 notifications.",
  into_id: "Say which one to merge this into.",
  ids: "Choose at least one suggestion.",
  value: "Choose one of the answers.",
  status: "That status is not one of the choices.",
  kind: "Choose person, place, project or interest.",
  aliases: "Other names are a list of words, none of them empty.",
  relation: "Say who they are to you in a few words.",
  archived: "Archived is yes or no.",
  task_id: "That task does not exist.",
  event_id: "That schedule item does not exist.",
  track_id: "That goal does not exist.",
  changes: "Those changes could not be understood.",
  options: "Choices are a list of answers.",
  track_kind: "Choose every day, certain days or stop doing.",
  days_of_week: "Days of the week are 1 (Monday) to 7 (Sunday), each once, at least one.",
  times_per_week: "Times a week is a whole number from 1 to 7.",
  nudge_time: "Write times like 09:30.",
  group_id: "That group does not exist.",
  filename: "The zip needs its file name.",
  byte_size: "That zip is empty, or can't be read.",
  started_on: "Write the start day like 2026-11-30.",
};

/** A day written right that does not exist (2026-02-31). */
const NO_SUCH_DAY: Record<string, string> = {
  due_on: "The due date is not a real date.",
  date: "Pick a real day for it.",
};

export function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const path = issue?.path ?? [];
  const field = [...path].reverse().find((segment): segment is string => typeof segment === "string" && segment in SENTENCES);
  // A track's shape rule says exactly what is wrong; the shared contract wrote it for the owner.
  if (issue?.code === "custom" && (issue.params as { shape?: boolean } | undefined)?.shape) throw invalid(issue.message);
  if (field && issue?.code === "custom" && NO_SUCH_DAY[field]) throw invalid(NO_SUCH_DAY[field]);
  throw invalid(field ? SENTENCES[field]! : "That request could not be understood.");
}

/** The numeric id in a route, or a 404 for anything that is not one. */
export function idParam(value: string): number {
  if (!/^\d{1,15}$/.test(value)) throw notFound();
  return Number(value);
}
