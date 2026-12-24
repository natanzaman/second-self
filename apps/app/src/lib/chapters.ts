import type { Chapter } from "@second-self/shared";
import { fromISODate } from "./dates";
import { addDays, daysBetween } from "./tracks";

// What the chapter screens work out from what the journal sends: where each
// chapter lies on the line of life, and the wording of its span and counts.
// Pure, so it is checked without a phone or a browser (test/chapters.test.ts).
// "Today" is always handed in, never read from a clock here.

/** Lines drawn side by side; more chapters at once than this share the last. */
export const MOST_LANES = 4;
/** Later than any day a chapter can end. */
const OPEN = "9999-12-31";

export interface LifeRow {
  /** Null for the row that marks today. */
  chapter: Chapter | null;
  /** The chapter's own line, from the left. */
  lane: number | null;
  /** Its line carries on up into the row above. */
  on: boolean;
  /** Lines of earlier chapters still going on as this one starts, passing through the row. */
  through: number[];
}

/**
 * The chapters as rows of a vertical line, latest start at the top, with today
 * marked where it falls. Each chapter takes the leftmost line that is free for
 * its days, so ones that follow each other share a line and ones that overlap
 * lie side by side.
 */
export function lifeLine(chapters: Chapter[], today: string): { rows: LifeRow[]; lanes: number } {
  if (chapters.length === 0) return { rows: [], lanes: 0 };
  const end = (chapter: Chapter) => chapter.ends_on ?? OPEN;

  const free: string[] = []; // the last day taken on each line
  const lanes = new Map<number, number>();
  for (const chapter of [...chapters].reverse()) {
    const found = free.findIndex((until) => until < chapter.starts_on);
    const lane = found === -1 ? free.length : found;
    free[lane] = end(chapter);
    lanes.set(chapter.id, Math.min(lane, MOST_LANES - 1));
  }

  const started = chapters.findIndex((chapter) => chapter.starts_on <= today);
  const at = started === -1 ? chapters.length : started;
  const marks: { date: string; chapter: Chapter | null }[] = chapters.map((chapter) => ({ date: chapter.starts_on, chapter }));
  marks.splice(at, 0, { date: today, chapter: null });

  const rows = marks.map(({ date, chapter }, index): LifeRow => {
    const passing = marks.slice(index + 1).flatMap(({ chapter: earlier }) => (earlier && end(earlier) >= date ? [lanes.get(earlier.id)!] : []));
    const above = marks[index - 1];
    return {
      chapter,
      lane: chapter ? lanes.get(chapter.id)! : null,
      on: !!chapter && !!above && end(chapter) >= above.date,
      through: [...new Set(passing)].sort((a, b) => a - b),
    };
  });
  return { rows, lanes: Math.min(free.length, MOST_LANES) };
}

function counted(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

/** Whole calendar months from one day to another. */
function monthsBetween(from: string, to: string): number {
  const [fromYear, fromMonth, fromDay] = from.split("-").map(Number);
  const [toYear, toMonth, toDay] = to.split("-").map(Number);
  return (toYear - fromYear) * 12 + (toMonth - fromMonth) - (toDay < fromDay ? 1 : 0);
}

/** "9 days", "6 weeks", "5 months", "3 years, 2 months", with "so far" while it is open. Null when an open one has not begun. */
export function lengthText(from: string, to: string | null, today: string): string | null {
  if (to === null && from > today) return null;
  // Both days belong to it, so it runs to the day after its last.
  const after = addDays(to ?? today, 1);
  const days = daysBetween(from, after);
  const months = monthsBetween(from, after);
  const years = Math.floor(months / 12);
  const text =
    days < 14
      ? counted(days, "day")
      : months < 1
        ? counted(Math.floor(days / 7), "week")
        : years < 1
          ? counted(months, "month")
          : [counted(years, "year"), months % 12 > 0 && counted(months % 12, "month")].filter(Boolean).join(", ");
  return to === null ? `${text} so far` : text;
}

/** "12 March 2024", always with its year. */
export function fullDay(iso: string): string {
  return fromISODate(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
}

/** "12 March 2024 to 4 June 2025", "Since 12 March 2024". */
export function spanText(from: string, to: string | null, today: string): string {
  if (to === null) return `${from > today ? "From" : "Since"} ${fullDay(from)}`;
  return from === to ? fullDay(from) : `${fullDay(from)} to ${fullDay(to)}`;
}

/** Its span and its length. The length never breaks inside, so on a narrow screen it goes to the next line whole. */
export function whenText(chapter: Pick<Chapter, "starts_on" | "ends_on">, today: string): string {
  const length = lengthText(chapter.starts_on, chapter.ends_on, today)?.replaceAll(" ", "\u00a0");
  return [spanText(chapter.starts_on, chapter.ends_on, today), length].filter(Boolean).join(", ");
}

export function entriesText(entries: number): string {
  return entries === 0 ? "No entries" : counted(entries, "entry", "entries");
}

/** "214 entries over 96 days, 48,120 words". */
export function totalsText({ entries, days, words }: { entries: number; days: number; words: number }): string {
  if (entries === 0) return "No entries on these days yet.";
  const over = `${entriesText(entries)} ${days === 1 ? "on" : "over"} ${counted(days, "day")}`;
  return words > 0 ? `${over}, ${counted(words, "word")}` : over;
}

/** Entries under the day they are about, in the order they come. */
export function byDay<E extends { occurred_on: string }>(entries: E[]): { date: string; entries: E[] }[] {
  const days: { date: string; entries: E[] }[] = [];
  for (const entry of entries) {
    const last = days.at(-1);
    if (last?.date === entry.occurred_on) last.entries.push(entry);
    else days.push({ date: entry.occurred_on, entries: [entry] });
  }
  return days;
}

/** A later page added to the entries on screen, each entry once. */
export function addLater<One extends { id: number | string }>(current: One[], later: One[]): One[] {
  const seen = new Set(current.map((one) => one.id));
  return [...current, ...later.filter((one) => !seen.has(one.id) && seen.add(one.id))];
}
