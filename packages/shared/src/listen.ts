import type { EntryKind, ISODate } from "./domain";

// Listen back: the owner's recordings one after another, with their words. No
// model is asked for any of it.

/** One stretch of a recording's words: a paragraph, or part of one when the subject changes inside it. */
export interface ListenPassage {
  /** Where in the recording it starts. Null when the transcript carries no times there. */
  start_ms: number | null;
  text: string;
}

export interface ListenItem {
  input_id: number;
  duration_ms: number | null;
  entry: { id: number; kind: EntryKind; occurred_on: ISODate };
  /** What it is about: its first moment's label, or else how the entry begins. */
  title: string | null;
  /** Its words as they read now. Empty until it has been transcribed. */
  passages: ListenPassage[];
}

/**
 * GET /api/listen?from&to&cursor -> Listen, in the order they happened (oldest
 * first), 30 at a time: the recordings of unarchived entries on those days, both
 * included; either can be left out. 422 when a day is not a date or they are out of order.
 */
export interface Listen {
  items: ListenItem[];
  next_cursor: string | null;
  /** How many there are in those days, and how long they are together, whichever page this is. */
  count: number;
  total_ms: number;
}
