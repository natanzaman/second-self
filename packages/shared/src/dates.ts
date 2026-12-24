import { z } from "zod";
import { isCalendarDate } from "./values";

// A calendar day, written "YYYY-MM-DD". The format alone lets through days
// that do not exist (2026-02-31), which Postgres then refuses; this checks
// the day is real.

export { isCalendarDate };

/** The format first, then whether the day exists: a refusal says which of the two was wrong. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine(isCalendarDate, { message: "That day does not exist", abort: true });
