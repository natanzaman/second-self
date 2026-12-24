import type { Entry, ISODate } from "./domain";

// Looking back: the year at a glance, what this day held before, a day picked
// at random, and the passages of other days that say something close to this
// entry's. All of it is read straight from what is already stored; none of it
// asks a model.

/** One day with something in it. Days with nothing are left out. */
export interface LookBackDay {
  date: ISODate;
  entries: number;
  /** Words in the current text of that day's entries. 0 while they are still being read. */
  words: number;
}

/** GET /api/look-back/year?year=2026 -> LookBackYear. Without `year`, the owner's current year. 422 when it is not a year. */
export interface LookBackYear {
  year: number;
  /** The owner's today, so the client can mark it and leave later days blank. */
  today: ISODate;
  /** Every year with an entry in it, newest first; empty for an empty journal. */
  years: number[];
  /** In date order. */
  days: LookBackDay[];
}

/** How far back a day is, as a span people say: 1 week, 1 month, 3 months, 6 months, or any number of years. */
export interface LookBackSpan {
  unit: "week" | "month" | "year";
  count: number;
}

export interface LookBackMemory {
  span: LookBackSpan;
  date: ISODate;
  /** As in the timeline, newest first. */
  entries: Entry[];
}

/** GET /api/look-back/today -> OnThisDay. Only spans whose day has an entry, the furthest back first. */
export interface OnThisDay {
  today: ISODate;
  memories: LookBackMemory[];
}

/** A day picked at random is at least this many days old, so it has had time to be forgotten. */
export const RANDOM_DAY_MIN_AGE_DAYS = 14;

/**
 * GET /api/look-back/random?not=2026-03-04 -> RandomDay. A day at random, each
 * equally likely however much it holds. `not` is the day already on screen,
 * which is not picked again while there is another.
 */
export interface RandomDay {
  /** Null when no entry is old enough yet. */
  day: { date: ISODate; entries: Entry[] } | null;
}

/** A passage from another entry that says something close to one of this entry's. */
export interface Echo {
  /** This entry's moment it answers to. */
  moment_id: number;
  moment: { id: number; text: string; label: string | null };
  entry: Pick<Entry, "id" | "kind" | "occurred_on">;
}

/** At most this many echoes, one for each other entry. */
export const MAX_ECHOES = 4;

/**
 * GET /api/entries/:id/echoes -> EchoList, closest first. Compares the stored
 * embeddings, so it costs nothing; empty when no embedding model is configured
 * or nothing is close enough.
 */
export interface EchoList {
  echoes: Echo[];
}
