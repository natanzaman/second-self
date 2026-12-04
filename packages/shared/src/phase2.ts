import { z } from "zod";
import { isoDate } from "./dates";
import type { EntryKind, ISODate, ISODateTime } from "./domain";
import type { Track } from "./tracks";

// Phase 2: basic extraction and actions.
//
// Extraction reads each moment and finds the people, places, projects and
// interests in it (entities, each appearance a mention with its quote), plus
// events, accomplishments, intentions and self-descriptions (extracted items).
// Intentions become suggestions in the inbox. Nothing becomes a task, a
// schedule item or a reminder until you accept it.

const isoDateTime = z.string().datetime({ offset: true });
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");

// --- entities: people, places, projects, interests ----------------------------

export const ENTITY_KINDS = ["person", "place", "project", "interest"] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export interface EntityRef {
  id: number;
  kind: EntityKind;
  name: string;
}

export interface Entity extends EntityRef {
  /** Other words you use for the same person or thing. */
  aliases: string[];
  /** Who a person is to you ("sister", "landlord"). People only. */
  relation: string | null;
  /** The sheet: what you have said about them, in your terms. Rebuilt from mentions. */
  summary: string | null;
  first_seen_on: ISODate | null;
  last_seen_on: ISODate | null;
  mention_count: number;
  entry_count: number;
  archived: boolean;
}

/** One appearance, in context. */
export interface Mention {
  id: number;
  entity: EntityRef;
  /** The words used for them here: "my sister". */
  surface: string;
  /** The exact passage. */
  quote: string;
  moment_id: number;
  entry_id: number;
  input_id: number;
  occurred_on: ISODate;
  /** Where `surface` sits in the moment's text, when it was found there. */
  start_char: number | null;
  end_char: number | null;
}

export const ITEM_KINDS = ["event", "accomplishment", "intention", "self_description"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** Something else a moment holds, with the exact quote it came from. */
export interface ExtractedItem {
  id: number;
  kind: ItemKind;
  /** A plain restatement in your terms. */
  text: string;
  quote: string;
  moment_id: number;
  entry_id: number;
  occurred_on: ISODate;
}

/** GET /api/entities?kind&q&archived -> EntityList. Most recently mentioned first. Merged entities are left out. */
export interface EntityList {
  entities: Entity[];
}

/** GET /api/entities/:id -> EntitySheet */
export interface EntitySheet {
  entity: Entity;
  /** Newest first. */
  mentions: Mention[];
  next_cursor: string | null;
  /** Who and what they come up with, strongest first. */
  related: { entity: EntityRef; strength: number; together_count: number }[];
  /** When they appear: mentions per month, oldest first. */
  months: { month: string; mentions: number }[];
}

/** GET /api/entities/:id/mentions?cursor -> MentionList (the next page of the sheet) */
export interface MentionList {
  mentions: Mention[];
  next_cursor: string | null;
}

/** PATCH /api/entities/:id -> { entity }. Your name, aliases and relation outrank the machine's from then on. */
export const updateEntityRequest = z.object({
  name: z.string().min(1).optional(),
  kind: z.enum(ENTITY_KINDS).optional(),
  aliases: z.array(z.string().min(1)).optional(),
  relation: z.string().nullable().optional(),
  archived: z.boolean().optional(),
});
export type UpdateEntityRequest = z.input<typeof updateEntityRequest>;

/** POST /api/entities/:id/merge -> { entity } (the survivor). This one's mentions and aliases move to `into_id`; nothing is deleted. */
export const mergeEntityRequest = z.object({ into_id: z.number().int().positive() });
export type MergeEntityRequest = z.input<typeof mergeEntityRequest>;

// --- suggestions: the inbox ---------------------------------------------------

export const SUGGESTION_KINDS = ["task", "goal", "reminder", "schedule_block", "check_in", "question", "track", "done_check"] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

export const SUGGESTION_STATUSES = ["pending", "accepted", "dismissed", "withdrawn"] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

export const PARTS_OF_DAY = ["morning", "afternoon", "evening"] as const;

/** The shapes a track offer can propose. A goal comes from a wish that keeps coming back, as a goal suggestion. */
export const TRACK_OFFER_KINDS = ["daily", "weekly", "avoid"] as const;
export type TrackOfferKind = (typeof TRACK_OFFER_KINDS)[number];

/** What a done check is about: a track's day, an open task, or a planned schedule item. */
export const DONE_CHECK_TARGETS = ["track", "task", "event"] as const;
export type DoneCheckTarget = (typeof DONE_CHECK_TARGETS)[number];
export type PartOfDay = (typeof PARTS_OF_DAY)[number];

/**
 * What a suggestion proposes. Which fields matter depends on the kind:
 *   task            title, due_on?, notes?
 *   reminder        title, remind_at
 *   schedule_block  title, date, start_time? end_time? part_of_day?
 *   goal            title, first_step (becomes a task when accepted)
 *   track           title, track_kind, days_of_week | times_per_week (weekly only), started_on,
 *                   nudge_time?, group_id?: an offer to start keeping track of something said
 *                   to be done regularly ("every day", "on Mondays", "three times a week") or
 *                   stopped ("no more coffee after 2"). Accepting makes the track as
 *                   POST /api/tracks would, under the same shape rules (trackShapeProblems).
 *                   A goal is not offered this way: a wish that keeps coming back is a goal.
 *   check_in        title, options (what happened to the thing a reminder kept nudging about):
 *                     "done"  it happened: the reminder is closed and its task or schedule item marked done
 *                     "keep"  still on: the reminder is set again for the same time tomorrow
 *                     "drop"  let it go: the reminder is cancelled, its task dropped or schedule item skipped
 *   done_check      target ("track" | "task" | "event"), target_id, target_title, day (a track's day),
 *                   state? ("kept" | "slipped", an avoid track), amount? (a counted track): an entry
 *                   seems to say this was done (or, for an avoid track, kept or slipped) on that
 *                   day, but not for certain. Accepting applies it as a certain match would
 *                   (refused, 409, when you have since marked that day or closed it yourself);
 *                   dismissing changes nothing; undoing (reopen) takes back what accepting did.
 *   question        title, options (whether a name is someone already known):
 *                     "merge:<entity id>"  the same as that entity: the two are merged
 *                     "separate"           someone or something new
 * Accepting with `changes` overrides any of these; that is an edit.
 */
export const suggestionProposal = z.object({
  title: z.string().min(1).optional(),
  notes: z.string().nullable().optional(),
  due_on: isoDate.nullable().optional(),
  remind_at: isoDateTime.nullable().optional(),
  date: isoDate.nullable().optional(),
  start_time: clockTime.nullable().optional(),
  end_time: clockTime.nullable().optional(),
  part_of_day: z.enum(PARTS_OF_DAY).nullable().optional(),
  first_step: z.string().nullable().optional(),
  /** Choices for a question or check-in: what each means is in `label`. */
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  // A track offer. The shape is sent whole: with track_kind, the days or count a week that go with it.
  track_kind: z.enum(TRACK_OFFER_KINDS).optional(),
  days_of_week: z.array(z.number().int().min(1).max(7)).max(7).nullable().optional(),
  times_per_week: z.number().int().min(1).max(7).nullable().optional(),
  nudge_time: clockTime.nullable().optional(),
  group_id: z.number().int().positive().nullable().optional(),
  started_on: isoDate.optional(),
  // A done check: what an entry seems to say was done, to confirm.
  target: z.enum(DONE_CHECK_TARGETS).optional(),
  target_id: z.number().int().positive().optional(),
  target_title: z.string().optional(),
  day: isoDate.nullable().optional(),
  state: z.enum(["kept", "slipped"]).nullable().optional(),
  amount: z.number().min(0).max(1_000_000).nullable().optional(),
});
export type SuggestionProposal = z.infer<typeof suggestionProposal>;

export interface Suggestion {
  id: number;
  kind: SuggestionKind;
  status: SuggestionStatus;
  title: string;
  /** The words that triggered it. Null for check-ins grown from a reminder. */
  quote: string | null;
  proposal: SuggestionProposal;
  /** Where it came from, to open the entry at that moment. */
  moment_id: number | null;
  entry_id: number | null;
  entry_kind: EntryKind | null;
  occurred_on: ISODate | null;
  /** The subject of a question. */
  entity: EntityRef | null;
  /** The rules that produced it, e.g. "propose@1". */
  rule_version: string;
  /** True when you accepted it with changes. */
  edited: boolean;
  /** Your changes, or your answer to a question. */
  decision: Record<string, unknown> | null;
  /**
   * What accepting it made. A goal makes a core memory and a goal track; its first step is a task on that track.
   * A track offer makes a track (track_id); an undone one, still pending, names the track accepting it again brings back.
   */
  result: { task_id?: number; event_id?: number; reminder_id?: number; core_memory_id?: number; track_id?: number } | null;
  created_at: ISODateTime;
  decided_at: ISODateTime | null;
}

/** GET /api/suggestions?status (default pending)&limit&cursor -> SuggestionList. Newest first. */
export interface SuggestionList {
  suggestions: Suggestion[];
  pending_count: number;
  next_cursor: string | null;
}

/**
 * POST /api/suggestions/:id/accept -> SuggestionDecision. `changes` makes it an edit. Only the fields' formats are checked here: a
 * track's shape is checked on the whole result, the proposal with the changes
 * over it, by the same rules as POST /api/tracks (trackShapeProblems). Accepting
 * an undone track offer again brings its track back with the shape it has: a
 * new title, group or nudge is applied, a new shape is refused.
 */
export const acceptSuggestionRequest = z.object({ changes: suggestionProposal.optional() });
export type AcceptSuggestionRequest = z.input<typeof acceptSuggestionRequest>;

/** POST /api/suggestions/accept -> { decisions: SuggestionDecision[] }. One tap for a whole plan. */
export const acceptSuggestionsRequest = z.object({ ids: z.array(z.number().int().positive()).min(1) });
export type AcceptSuggestionsRequest = z.input<typeof acceptSuggestionsRequest>;

/** POST /api/suggestions/:id/dismiss -> SuggestionDecision */

/** POST /api/suggestions/:id/answer -> SuggestionDecision. For questions and check-ins: one of the proposal's option values. */
export const answerSuggestionRequest = z.object({ value: z.string().min(1) });
export type AnswerSuggestionRequest = z.input<typeof answerSuggestionRequest>;

/** POST /api/suggestions/:id/reopen -> SuggestionDecision. Undo a decision: back to pending, and what accepting made is dropped or cancelled. */

export interface SuggestionDecision {
  suggestion: Suggestion;
  task?: Task;
  event?: ScheduleItem;
  reminder?: Reminder;
  /** The track an accepted goal or track offer made (or brought back). */
  track?: Track;
}

// --- tasks, schedule, reminders ------------------------------------------------

export const TASK_STATUSES = ["open", "done", "dropped"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** How something came to be marked done: by you, or matched from what you journaled. */
export type DoneSource = "you" | "journal";

export interface Task {
  id: number;
  title: string;
  notes: string | null;
  due_on: ISODate | null;
  status: TaskStatus;
  done_at: ISODateTime | null;
  done_source: DoneSource | null;
  /** The passage where you said it was done, when the journal marked it. */
  done_moment: { moment_id: number; entry_id: number; quote: string } | null;
  /** The suggestion it came from, with the words that triggered it. Null when you made it yourself. */
  suggestion_id: number | null;
  quote: string | null;
  /** The goal track this task is a step of. */
  track_id: number | null;
  created_at: ISODateTime;
}

/** GET /api/tasks?status (default open) -> { tasks }. Open: due first, then newest. */
/** POST /api/tasks -> { task } (201) */
export const createTaskRequest = z.object({
  title: z.string().min(1),
  notes: z.string().nullable().optional(),
  due_on: isoDate.nullable().optional(),
  /** Make it a step of a goal track. Only a goal track's id. */
  track_id: z.number().int().positive().nullable().optional(),
});
export type CreateTaskRequest = z.input<typeof createTaskRequest>;

/** PATCH /api/tasks/:id -> { task }. Marking done sets done_source "you"; reopening clears it. Tasks are dropped, never deleted. */
export const updateTaskRequest = z.object({
  title: z.string().min(1).optional(),
  notes: z.string().nullable().optional(),
  due_on: isoDate.nullable().optional(),
  status: z.enum(TASK_STATUSES).optional(),
  /** Move it onto a goal track, or off one with null. */
  track_id: z.number().int().positive().nullable().optional(),
});
export type UpdateTaskRequest = z.input<typeof updateTaskRequest>;

export const SCHEDULE_STATUSES = ["planned", "done", "skipped"] as const;
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number];

/** A block on a day's schedule. (The `events` table.) */
export interface ScheduleItem {
  id: number;
  title: string;
  date: ISODate;
  /** "HH:MM" in your own time zone. */
  start_time: string | null;
  end_time: string | null;
  /** Used when no time was given. */
  part_of_day: PartOfDay | null;
  status: ScheduleStatus;
  done_source: DoneSource | null;
  done_moment: { moment_id: number; entry_id: number; quote: string } | null;
  suggestion_id: number | null;
  quote: string | null;
  created_at: ISODateTime;
}

/** GET /api/events?from&to -> { events }. In day and time order. */
/** POST /api/events -> { event } (201) */
export const createEventRequest = z.object({
  title: z.string().min(1),
  date: isoDate,
  start_time: clockTime.nullable().optional(),
  end_time: clockTime.nullable().optional(),
  part_of_day: z.enum(PARTS_OF_DAY).nullable().optional(),
});
export type CreateEventRequest = z.input<typeof createEventRequest>;

/** PATCH /api/events/:id -> { event } */
export const updateEventRequest = createEventRequest.partial().extend({ status: z.enum(SCHEDULE_STATUSES).optional() });
export type UpdateEventRequest = z.input<typeof updateEventRequest>;

export const REMINDER_STATUSES = ["scheduled", "sent", "acknowledged", "cancelled", "converted"] as const;
export type ReminderStatus = (typeof REMINDER_STATUSES)[number];

export interface Reminder {
  id: number;
  title: string;
  remind_at: ISODateTime;
  /**
   * scheduled: not yet due. sent: you were nudged and have not answered.
   * acknowledged: you answered. cancelled: you called it off.
   * converted: it went unanswered several times and became a check-in in the inbox.
   */
  status: ReminderStatus;
  /** Nudges sent without an answer. */
  sent_count: number;
  task_id: number | null;
  event_id: number | null;
  suggestion_id: number | null;
  quote: string | null;
  created_at: ISODateTime;
}

/** GET /api/reminders?status -> { reminders }. Soonest first. Default: scheduled and sent. */
/** POST /api/reminders -> { reminder } (201) */
export const createReminderRequest = z.object({
  title: z.string().min(1),
  remind_at: isoDateTime,
  task_id: z.number().int().positive().optional(),
  event_id: z.number().int().positive().optional(),
});
export type CreateReminderRequest = z.input<typeof createReminderRequest>;

/** PATCH /api/reminders/:id -> { reminder }. Change the time or title, or cancel. */
export const updateReminderRequest = z.object({
  title: z.string().min(1).optional(),
  remind_at: isoDateTime.optional(),
  status: z.enum(["scheduled", "cancelled"]).optional(),
});
export type UpdateReminderRequest = z.input<typeof updateReminderRequest>;

/** POST /api/reminders/:id/acknowledge -> { reminder }. "Got it": stops the nudging. */

// --- the day -------------------------------------------------------------------

/**
 * GET /api/today?date (default: today in your time zone) -> Today
 *
 * The daily rhythm in one read. In the morning, the plan you said or typed shows
 * up as pending schedule suggestions to confirm in one tap. During the day, what
 * you accepted. In the evening, what your journal says got done.
 */
export interface Today {
  date: ISODate;
  /** Pending schedule suggestions for this day, grouped by the entry that held the plan. */
  plan: { entry_id: number; suggestions: Suggestion[] }[];
  schedule: ScheduleItem[];
  /** Open tasks due on or before this day, then undated open tasks, then tasks done this day. */
  tasks: Task[];
  /** Reminders due this day, plus any still waiting for an answer. */
  reminders: Reminder[];
  /** What this day's entries say you got done. */
  accomplishments: ExtractedItem[];
  /** Pending suggestions in the whole inbox. */
  inbox_count: number;
}

// --- account and notifications ---------------------------------------------------

/**
 * PATCH /api/account -> SessionState. The client reports its IANA time zone so
 * "tomorrow at nine" means your nine. The owner may also set how an unanswered
 * reminder nudges: minutes before notifying again (5 to 1440), and how many
 * notifications before it becomes a check-in (1 to 10); null for either goes
 * back to the server's default. Send at least one field.
 */
export const updateAccountRequest = z
  .object({
    time_zone: z.string().min(1).optional(),
    reminder_nudge_minutes: z.number().int().min(5).max(1440).nullable().optional(),
    reminder_max_nudges: z.number().int().min(1).max(10).nullable().optional(),
  })
  .refine((body) => body.time_zone !== undefined || body.reminder_nudge_minutes !== undefined || body.reminder_max_nudges !== undefined, {
    path: ["account"],
    message: "Nothing to change.",
  });
export type UpdateAccountRequest = z.input<typeof updateAccountRequest>;

/**
 * GET /api/push -> PushSettings. What the browser needs to subscribe to web push.
 * A browser registers with POST /api/devices: platform "web", push_token = the
 * PushSubscription as a JSON string. An iPhone registers its APNs device token.
 */
export interface PushSettings {
  /** VAPID public key for web push, or null when the server has none configured. */
  web_public_key: string | null;
  /** True when the server can send to iPhones (APNs credentials present). */
  ios: boolean;
}

// --- what an entry changed ------------------------------------------------------

/**
 * Something an entry marked by itself, because it said so for certain: a
 * track's day ticked (track_day, id is the day's row), or an open task or a
 * planned schedule item closed. `undone` once it no longer stands as the entry
 * left it (undone, or changed by hand since).
 */
export interface EntryTick {
  kind: "track_day" | "task" | "event";
  id: number;
  track_id: number | null;
  day: ISODate | null;
  /** The track's, task's or schedule item's title. */
  title: string;
  /** kept or slipped, for a track's day. */
  state: "kept" | "slipped" | null;
  amount: number | null;
  /** The entry's words that said so. */
  quote: string | null;
  undone: boolean;
}

/**
 * GET /api/entries/:id/changes -> EntryChanges. What processing the entry
 * ticked or closed by itself, and the done checks it left in the inbox
 * (pending ones) to confirm or dismiss with the suggestion routes.
 */
export interface EntryChanges {
  ticks: EntryTick[];
  checks: Suggestion[];
}

/**
 * POST /api/entries/:id/changes/undo -> EntryChanges. Takes back one tick: a
 * ticked day is cleared (it never replaced anything), a closed task is open
 * again, a done schedule item planned again. 409 when it no longer stands as
 * the entry left it (already undone, or changed by hand since).
 */
export const undoEntryChangeRequest = z.object({ kind: z.enum(["track_day", "task", "event"]), id: z.number().int().positive() });
export type UndoEntryChangeRequest = z.input<typeof undoEntryChangeRequest>;
