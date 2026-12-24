import type { BookRange } from "@second-self/shared";

// Which days a book holds. Pure, so it is checked without a phone or a
// browser (test/book.test.ts). Opening it is in openBook.

export type Stretch = "this" | "last" | "days";

/** The first and last day of a book; null when the two chosen are out of order. */
export function rangeFor(stretch: Stretch, today: string, days: BookRange): BookRange | null {
  if (stretch === "days") return days.from <= days.to ? days : null;
  const year = Number(today.slice(0, 4)) - (stretch === "last" ? 1 : 0);
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

export function bookPath({ from, to }: BookRange): string {
  return `/api/book?from=${from}&to=${to}`;
}
