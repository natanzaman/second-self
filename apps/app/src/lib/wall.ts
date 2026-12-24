import type { WallItem } from "@second-self/shared";
import { dayAndMonth, duration, fromISODate } from "./dates";

// What the wall works out from what the journal sends: its months, how many
// tiles go across, and which are close enough to the screen to load. Pure, so
// it is checked without a phone or a browser (test/wall.test.ts).

export interface WallMonth {
  /** "YYYY-MM" */
  month: string;
  title: string;
  items: WallItem[];
}

/** Tiles by the month they are about, in the order given. */
export function byMonth(items: WallItem[]): WallMonth[] {
  const months: WallMonth[] = [];
  for (const item of items) {
    const month = item.entry.occurred_on.slice(0, 7);
    let last = months.at(-1);
    if (last?.month !== month) {
      last = { month, title: fromISODate(`${month}-01`).toLocaleDateString(undefined, { month: "long", year: "numeric" }), items: [] };
      months.push(last);
    }
    last.items.push(item);
  }
  return months;
}

/** One page after another. An entry given an earlier date meanwhile comes round again; it is shown once. */
export function joined(items: WallItem[], next: WallItem[]): WallItem[] {
  const known = new Set(items.map((item) => item.input_id));
  return [...items, ...next.filter((item) => !known.has(item.input_id))];
}

/** How many tiles go across: three on a phone, up to six. */
export function columnsFor(width: number): number {
  return Math.min(6, Math.max(3, Math.floor(width / 160)));
}

/** Whether a tile is on the screen or within one screen of it. A tile with no size is on a hidden screen. */
export function isNear(top: number, height: number, screen: number): boolean {
  return height > 0 && top <= screen * 2 && top + height >= -screen;
}

/** "Film, 1:05, 3 March. How it begins" */
export function tileLabel({ kind, photo, duration_ms, entry }: WallItem): string {
  const what = [kind === "video" ? "Film" : photo ? "Photo" : "Page", kind === "video" && duration(duration_ms), dayAndMonth(entry.occurred_on)].filter(Boolean).join(", ");
  return entry.preview ? `${what}. ${entry.preview}` : what;
}
