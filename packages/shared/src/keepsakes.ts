import { z } from "zod";
import { isoDate } from "./dates";
import type { Entry, EntryKind, ISODate, ISODateTime } from "./domain";
import type { EntityKind } from "./phase2";
import { keptText } from "./text";

// What the owner makes by hand from Look back: letters to a later self,
// chapters of a life, and decisions held against how they turned out; and two
// more ways to see the entries: a wall of pages and films, and a book. No model
// is asked for any of it.

// --- letters ------------------------------------------------------------------

/**
 * A letter to a later self. The app is only sent its text once it has been
 * opened. The full export (GET /api/export) does include the text of sealed
 * letters, because an export is complete.
 */
export interface Letter {
  id: number;
  /** The day it was written. */
  sealed_on: ISODate;
  /** The first day it can be opened. */
  open_on: ISODate;
  opened_at: ISODateTime | null;
  /** Null until it has been opened. */
  body: string | null;
}

/** GET /api/letters -> LetterList */
export interface LetterList {
  today: ISODate;
  /** Can be opened now and has not been, longest waiting first. */
  ready: Letter[];
  /** Still sealed, soonest first. */
  sealed: Letter[];
  /** Opened, newest first. */
  opened: Letter[];
}

/** POST /api/letters -> { letter } (201, or 200 when client_uid was already saved). 422 unless open_on is after today and within 50 years. */
export const createLetterRequest = z.object({
  body: z.string().trim().min(1).max(100_000),
  open_on: isoDate,
  client_uid: keptText().min(1).max(200).optional(),
});
export type CreateLetterRequest = z.input<typeof createLetterRequest>;

/** POST /api/letters/:id/open -> { letter }, with its text. 409 `sealed` before its day. Opening again changes nothing. */
export interface LetterResponse {
  letter: Letter;
}

// --- chapters -------------------------------------------------------------------

export interface Chapter {
  id: number;
  title: string;
  note: string | null;
  starts_on: ISODate;
  /** Null while it is still going on. */
  ends_on: ISODate | null;
  archived: boolean;
  /** Unarchived entries whose day falls inside it, up to today. */
  entries: number;
}

/** GET /api/chapters[?archived=1] -> ChapterList, latest start first. */
export interface ChapterList {
  today: ISODate;
  chapters: Chapter[];
  archived_count: number;
}

/** POST /api/chapters -> { chapter } (201, or 200 when client_uid was already saved). 422 when it ends before it starts. Chapters may overlap. */
export const createChapterRequest = z.object({
  title: keptText().trim().min(1).max(200),
  note: keptText().max(10_000).nullish(),
  starts_on: isoDate,
  ends_on: isoDate.nullish(),
  client_uid: keptText().min(1).max(200).optional(),
});
export type CreateChapterRequest = z.input<typeof createChapterRequest>;

/** PATCH /api/chapters/:id -> { chapter }. POST /api/chapters/:id/archive and .../unarchive -> { chapter }. */
export const updateChapterRequest = createChapterRequest.omit({ client_uid: true }).partial();
export type UpdateChapterRequest = z.input<typeof updateChapterRequest>;
export interface ChapterResponse {
  chapter: Chapter;
}

/** GET /api/chapters/:id -> ChapterDetail */
export interface ChapterDetail {
  chapter: Chapter;
  /** Different days with an entry. */
  days: number;
  words: number;
  /** Who and what came up in the most entries inside it: up to 12, most first. Merged and archived ones left out. */
  mentioned: { id: number; kind: EntityKind; name: string; entries: number }[];
}

/** GET /api/chapters/:id/entries?cursor -> EntryList, in the order they happened (oldest first), 30 at a time. */

// --- decisions -------------------------------------------------------------------

export const DECISION_VERDICTS = ["better", "expected", "worse"] as const;
export type DecisionVerdict = (typeof DECISION_VERDICTS)[number];

export interface Decision {
  id: number;
  title: string;
  why: string | null;
  /** What was expected to happen, as written then. */
  expected: string | null;
  /** How sure, 0 to 100. */
  confidence: number | null;
  decided_on: ISODate;
  /** The day to look at it again. */
  review_on: ISODate | null;
  outcome: string | null;
  /** How it turned out against what was expected. Null until it has been looked at again. */
  verdict: DecisionVerdict | null;
  reviewed_on: ISODate | null;
  archived: boolean;
  /** What was written can still be changed: only on the day it was recorded, so hindsight cannot rewrite it. */
  editable: boolean;
}

/** GET /api/decisions[?archived=1] -> DecisionList. With archived=1, `due` and `waiting` are empty and `reviewed` holds every archived one. */
export interface DecisionList {
  today: ISODate;
  /** Not looked at again yet, and its day has come: longest waiting first. */
  due: Decision[];
  /** Not looked at again yet: soonest review first, those with no day last. */
  waiting: Decision[];
  /** Looked at again, newest first. */
  reviewed: Decision[];
  archived_count: number;
}

/** POST /api/decisions -> { decision } (201, or 200 when client_uid was already saved). decided_on defaults to today and cannot be later; review_on must be after decided_on. */
export const createDecisionRequest = z.object({
  title: keptText().trim().min(1).max(300),
  why: keptText().max(20_000).nullish(),
  expected: keptText().max(20_000).nullish(),
  confidence: z.number().int().min(0).max(100).nullish(),
  decided_on: isoDate.optional(),
  review_on: isoDate.nullish(),
  client_uid: keptText().min(1).max(200).optional(),
});
export type CreateDecisionRequest = z.input<typeof createDecisionRequest>;

/** PATCH /api/decisions/:id -> { decision }. review_on can change until it is reviewed; the rest only while `editable`, else 409 `fixed`. */
export const updateDecisionRequest = createDecisionRequest.omit({ client_uid: true }).partial();
export type UpdateDecisionRequest = z.input<typeof updateDecisionRequest>;

/** POST /api/decisions/:id/review -> { decision }. Can be sent again to put the outcome right. POST .../archive, .../unarchive -> { decision }. */
export const reviewDecisionRequest = z.object({
  verdict: z.enum(DECISION_VERDICTS),
  outcome: keptText().max(20_000).nullish(),
});
export type ReviewDecisionRequest = z.input<typeof reviewDecisionRequest>;
export interface DecisionResponse {
  decision: Decision;
}

// --- the wall of pages and films ---------------------------------------------------

export interface WallItem {
  input_id: number;
  kind: "image" | "video";
  /** A picture that came with an imported entry, not a page photographed to be read. Left out when it is not. */
  photo?: boolean;
  duration_ms: number | null;
  entry: { id: number; kind: EntryKind; occurred_on: ISODate; preview: string | null };
}

/** GET /api/wall?kind=image|video&cursor -> Wall, newest day first, 40 at a time. Unarchived entries only. */
export interface Wall {
  items: WallItem[];
  next_cursor: string | null;
}

// --- the book -------------------------------------------------------------------------

/**
 * GET /api/book?from=2026-01-01&to=2026-12-31 -> a whole web page (text/html)
 * laid out for printing: every entry of those days in order, with its photographed
 * pages. Nothing in it loads from anywhere else. 422 when the days are not dates or out of order.
 */
export interface BookRange {
  from: ISODate;
  to: ISODate;
}

export type { Entry };
