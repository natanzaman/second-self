import type { LookBackDay, LookBackSpan } from "@second-self/shared";
import { fromISODate } from "./dates";
import { addDays, isoWeekday, monthDays } from "./tracks";

// What the Look back screen works out from what the journal sends: the month
// grids, how strongly each day is filled, and its wording. Pure, so it is
// checked without a phone or a browser (test/lookBack.test.ts).
//
// Days are "YYYY-MM-DD" in the owner's time zone, and "today" is always the
// journal's, never this device's clock. Weeks start on Monday.

export type Strength = 1 | 2 | 3 | 4;

export interface MonthCell {
  date: string;
  state: "entries" | "empty" | "future";
  /** 0 for a day with nothing in it. */
  level: Strength | 0;
  today: boolean;
  /** What is in it; null for an empty day or one still to come. */
  day: LookBackDay | null;
}

/** The twelve months of a year, as "YYYY-MM". */
export function monthsOf(year: number): string[] {
  return Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, "0")}`);
}

/** A month as weeks from Monday; the places before the 1st and after the last are null. */
export function monthCells(month: string, today: string, days: Map<string, LookBackDay>, levels: Map<string, Strength>): (MonthCell | null)[][] {
  const { first, last } = monthDays(month);
  const cells: (MonthCell | null)[] = Array.from({ length: isoWeekday(first) - 1 }, () => null);
  for (let date = first; date <= last; date = addDays(date, 1)) {
    const day = date <= today ? (days.get(date) ?? null) : null;
    cells.push({ date, state: date > today ? "future" : day ? "entries" : "empty", level: day ? (levels.get(date) ?? 1) : 0, today: date === today, day });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}

/**
 * How strongly each day is filled: which quarter of these days it falls in by
 * its words. Equal days share the middle of the places they take up, so a day
 * on its own, or a year of equal days, is neither faint nor full. A day whose
 * words are not known yet is the faintest and does not move the others.
 */
export function strengths(days: LookBackDay[]): Map<string, Strength> {
  const sorted = days.map((day) => day.words).filter((words) => words > 0).sort((a, b) => a - b);
  const levels = new Map<string, Strength>();
  for (const { date, words } of days) {
    if (words <= 0) {
      levels.set(date, 1);
      continue;
    }
    const middle = (sorted.indexOf(words) + sorted.lastIndexOf(words) + 1) / 2;
    levels.set(date, Math.min(4, Math.floor((4 * middle) / sorted.length) + 1) as Strength);
  }
  return levels;
}

/** "One year ago", "3 months ago". */
export function spanText({ unit, count }: LookBackSpan): string {
  return count === 1 ? `One ${unit} ago` : `${count} ${unit}s ago`;
}

function counted(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

/** A year in a line: "42 days, 18,300 words". */
export function summaryText(days: LookBackDay[]): string {
  if (days.length === 0) return "Nothing here yet.";
  const words = days.reduce((sum, day) => sum + day.words, 0);
  return [counted(days.length, "day", "days"), words > 0 && counted(words, "word", "words")].filter(Boolean).join(", ");
}

/** A day's button, said aloud: "12 November, 2 entries, 340 words". */
export function dayLabel(day: LookBackDay): string {
  const date = fromISODate(day.date).toLocaleDateString(undefined, { day: "numeric", month: "long" });
  return [date, counted(day.entries, "entry", "entries"), day.words > 0 && counted(day.words, "word", "words")].filter(Boolean).join(", ");
}

/** The first year the journal shows; the API refuses earlier ones. */
const FIRST_YEAR = 1900;

/** The nearest years with something in them either side of the one shown. This year is always one of them. */
export function nearYears(years: number[], shown: number, current: number): { previous: number | null; next: number | null } {
  const all = [...years.filter((year) => year >= FIRST_YEAR && year < current), current];
  const before = all.filter((year) => year < shown);
  const after = all.filter((year) => year > shown);
  return { previous: before.length ? Math.max(...before) : null, next: after.length ? Math.min(...after) : null };
}

const UNDER_LOOK_BACK = ["/look-back", "/letters", "/chapters", "/decisions", "/wall", "/book", "/listen"];

/** Whether a path is Look back or one of the screens reached from it. */
export const inLookBack = (path: string): boolean => UNDER_LOOK_BACK.some((one) => path === one || path.startsWith(`${one}/`));
