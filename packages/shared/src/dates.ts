import { z } from "zod";

// A calendar day, written "YYYY-MM-DD". The format alone lets through days
// that do not exist (2026-02-31), which Postgres then refuses; this checks
// the day is real.

/** A real calendar day written "YYYY-MM-DD". */
export function isCalendarDate(value: unknown): value is string {
  // Year 0000 is not a day Postgres keeps (it has no year zero).
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  // Date.parse rolls 2026-02-31 over to March 3rd; a real day reads back the same.
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** The format first, then whether the day exists: a refusal says which of the two was wrong. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine(isCalendarDate, { message: "That day does not exist", abort: true });
