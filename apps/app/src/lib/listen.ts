import type { BookRange, Chapter, ListenItem, ListenPassage } from "@second-self/shared";
import { addDays } from "./tracks";

// Listening back, worked out away from any player: which days to hear, what
// comes before and after, where a jump lands, and which words are being said.
// Pure, so it is checked without a phone or a browser (test/listen.test.ts).

// --- what to hear -----------------------------------------------------------------

export type Stretch = "month" | "lastMonth" | "year" | "chapter" | "days";

/** The first and last day to hear; null when the two chosen are out of order, or no chapter is chosen yet. */
export function rangeFor(stretch: Stretch, today: string, days: BookRange, chapter: Pick<Chapter, "starts_on" | "ends_on"> | null): BookRange | null {
  const firstOfMonth = `${today.slice(0, 7)}-01`;
  if (stretch === "month") return { from: firstOfMonth, to: today };
  if (stretch === "lastMonth") {
    const to = addDays(firstOfMonth, -1);
    return { from: `${to.slice(0, 7)}-01`, to };
  }
  if (stretch === "year") return { from: `${today.slice(0, 4)}-01-01`, to: today };
  const chosen = stretch === "days" ? days : chapter && { from: chapter.starts_on, to: chapter.ends_on ?? today };
  return chosen && chosen.from <= chosen.to ? chosen : null;
}

export function listenPath({ from, to }: BookRange, cursor: string | null = null): string {
  return `/api/listen?from=${from}&to=${to}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
}

/** "1 hour 12 minutes", "4 minutes", "35 seconds" */
export function inWords(ms: number): string {
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return count(seconds, "second");
  const minutes = Math.round(seconds / 60);
  const rest = minutes % 60;
  if (minutes < 60) return count(minutes, "minute");
  return [count(Math.floor(minutes / 60), "hour"), rest > 0 && count(rest, "minute")].filter(Boolean).join(" ");
}

/** "12 recordings, 48 minutes" */
export function summary(count: number, totalMs: number): string {
  const many = `${count.toLocaleString()} ${count === 1 ? "recording" : "recordings"}`;
  return totalMs > 0 ? `${many}, ${inWords(totalMs)}` : many;
}

/** One page after another. An entry given a later date meanwhile comes round again; it is heard once. */
export function joined(items: ListenItem[], next: ListenItem[]): ListenItem[] {
  const known = new Set(items.map((item) => item.input_id));
  return [...items, ...next.filter((item) => !known.has(item.input_id))];
}

// --- the queue --------------------------------------------------------------------

/** The quiet between one recording and the next. */
export const PAUSE_MS = 1200;
/** Previous goes back to the start first, once this much has been heard. */
export const RESTART_MS = 3000;
export const BACK_MS = 15_000;
/** Links last five minutes; after a pause this long a new one is fetched rather than trusted. */
export const LINK_TRUSTED_MS = 3 * 60_000;

export interface Now {
  /** Which recording, counted from the first. */
  index: number;
  /** Where in it. */
  at: number;
  /** Playing, or about to be. */
  playing: boolean;
  /** One has ended and the next has not started. */
  between: boolean;
  /** The last one has ended. */
  over: boolean;
}

export const START: Now = { index: 0, at: 0, playing: false, between: false, over: false };

const opened = (now: Now, index: number, at = 0): Now => ({ index, at, playing: now.playing, between: false, over: false });

/** The next one, going on playing if it was; the same when there is none. `count` is every one there is, loaded or not. */
export function next(now: Now, count: number): Now {
  return now.index + 1 < count ? opened(now, now.index + 1) : now;
}

/** Back to its start, or to the one before when it has barely begun. */
export function previous(now: Now): Now {
  return opened(now, now.at > RESTART_MS ? now.index : Math.max(0, now.index - 1));
}

/** One has played to its end: the next is lined up behind a short quiet, or it was the last. */
export function ended(now: Now, count: number): Now {
  if (now.index + 1 < count) return { index: now.index + 1, at: 0, playing: true, between: true, over: false };
  return { ...now, playing: false, between: false, over: true };
}

/** Play after the last one starts again from the first. */
export function resumed(now: Now): Now {
  return now.over ? { ...START, playing: true } : { ...now, playing: true, between: false };
}

/** Somewhere else in the same recording, kept inside it. */
export function moved(now: Now, to: number, length: number | null): Now {
  return { ...now, at: Math.max(0, length === null ? to : Math.min(to, length)), between: false, over: false };
}

/** Whether to fetch the next page now, so it is there before it is needed. */
export function needsMore(index: number, loaded: number, cursor: string | null): boolean {
  return cursor !== null && index >= loaded - 5;
}

/**
 * Whether a recording that failed deserves another link: links expire while a
 * long one plays. Failing twice in the same place is not the link.
 */
export function worthAnother(failedAt: number | null, at: number): boolean {
  return failedAt === null || Math.abs(at - failedAt) > 1000;
}

// --- the words --------------------------------------------------------------------

/**
 * Which words are being said: the last that start at or before now. Several
 * with one time are one stretch the transcript could not split, so its first
 * stands for it. Null when none carry a time.
 */
export function currentPassage(passages: ListenPassage[], at: number): number | null {
  let found: number | null = null;
  let start = -1;
  for (const [index, passage] of passages.entries()) {
    if (passage.start_ms === null) continue;
    if (found === null || (passage.start_ms <= at && passage.start_ms > start)) {
      found = index;
      start = passage.start_ms;
    }
  }
  return found;
}
