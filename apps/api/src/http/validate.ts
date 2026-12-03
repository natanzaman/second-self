import type { ZodType } from "zod";
import { invalid, notFound } from "../errors";

// Reading a request body against the shared contract. What is wrong is said in
// a sentence the owner can read, never in a validator's own words.

const SENTENCES: Record<string, string> = {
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
  if (field && issue?.code === "custom" && NO_SUCH_DAY[field]) throw invalid(NO_SUCH_DAY[field]);
  throw invalid(field ? SENTENCES[field]! : "That request could not be understood.");
}

/** The numeric id in a route, or a 404 for anything that is not one. */
export function idParam(value: string): number {
  if (!/^\d{1,15}$/.test(value)) throw notFound();
  return Number(value);
}
