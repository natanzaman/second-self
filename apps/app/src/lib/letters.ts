import { isCalendarDate } from "@second-self/shared/values";

// Letters to a later self: when one opens, and the unsent draft kept on this device.

export const SPANS = [
  { value: "1", label: "One month" },
  { value: "6", label: "Six months" },
  { value: "12", label: "One year" },
  { value: "60", label: "Five years" },
] as const;
export type Span = (typeof SPANS)[number]["value"];

/** Some months on by the calendar: the same day, or the month's last when it is shorter. */
export function later(from: string, months: number): string {
  const [year, month, day] = from.split("-").map(Number);
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0));
  last.setUTCDate(Math.min(day, last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}

/** The day a new letter opens unless another is chosen: a year on. */
export const defaultDay = (today: string) => later(today, 12);

export function chosenSpan(openOn: string, today: string): Span | "other" {
  return SPANS.find((span) => later(today, Number(span.value)) === openOn)?.value ?? "other";
}

/** Why a letter cannot open on that day, or null when it can. The same limits as the server's. */
export function dayProblem(openOn: string, today: string): string | null {
  if (openOn <= today) return "Choose a day after today.";
  if (openOn > `${Number(today.slice(0, 4)) + 50}${today.slice(4)}`) return "Choose a day within 50 years.";
  return null;
}

export interface LetterDraft {
  body: string;
  open_on: string;
  /** Sent with the letter, so a save repeated after a lost answer makes one letter. A changed draft gets a new one. */
  uid: string;
}

/** What to keep on the device; null when there is nothing worth keeping. */
export function draftOf(draft: LetterDraft): string | null {
  return draft.body.trim() ? JSON.stringify(draft) : null;
}

function parsed(kept: string | null): Partial<Record<keyof LetterDraft, unknown>> | null {
  try {
    return JSON.parse(kept ?? "null");
  } catch {
    return null; // Not a draft: start afresh.
  }
}

export function readDraft(kept: string | null, today: string, newUid: string): LetterDraft {
  const found = parsed(kept);
  if (typeof found?.body !== "string") return { body: "", open_on: defaultDay(today), uid: newUid };
  return {
    body: found.body,
    open_on: isCalendarDate(found.open_on) && !dayProblem(found.open_on, today) ? found.open_on : defaultDay(today),
    uid: typeof found.uid === "string" && found.uid ? found.uid : newUid,
  };
}

export const readyLine = (written: string) => `A letter you wrote on ${written} is ready to open.`;
