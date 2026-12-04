import type { ISODate, SuggestionKind, SuggestionProposal } from "@second-self/shared";
import { sql } from "kysely";
import { AiError, TransientError, ai } from "../ai";
import { DONE_MATCH_SCHEMA, DONE_MATCH_SCHEMA_WITH_TRACKS } from "../ai/extraction-schemas";
import { db, json } from "../db";
import type { EntryRow, ExtractedItemRow, PipelineRunRow, Rulebook, TrackRow } from "../db/schema";
import { closeFromJournal } from "../domain/actions";
import { entryMarkProblem, markDayFromEntry } from "../domain/tracks";
import { findEntry } from "../domain/entries";
import { ownerTimeZone, phraseSimilarity } from "../domain/extraction";
import { fetchRulebook, param, rulebookLabel } from "../domain/rulebooks";
import { squish } from "../domain/text";
import { addDays, dayIn, daysBetween, instantIn, resolveWhen, weekdayOf, type WhenWords } from "../domain/when";
import type { Recurrence } from "./extract";
import { budgetStop } from "./budget";
import { recordRun, type Outcome, type PassContext } from "./pass";

// Pass 7. Turns what you said you intend into suggestions for the inbox, and
// notices when an entry says something on your list got done.
//
// Nothing here creates a task, a reminder or a schedule item. A suggestion
// waits until you accept, edit or dismiss it. The one thing this pass changes
// on its own is marking an open task or a planned item done when your own
// words say it is ("the evening match"), and only when the match is certain.
//
// From propose@3, something you say you will do regularly, or will stop doing,
// is offered as a track to keep ("Want to start tracking this?") instead.
//
// From propose@4, what was done is also matched against your daily, weekly and
// avoid tracks, on the day it happened. A certain match ticks that day; a
// probable one (for a track, a task or a schedule item) becomes a done check
// in the inbox, which nothing applies until you confirm it. An avoid track is
// never ticked by itself, and a goal track is never matched.

interface Planned {
  item: ExtractedItemRow;
  kind: SuggestionKind;
  title: string;
  proposal: SuggestionProposal;
  entity_id?: number | null;
}

interface Skipped {
  item_id: number;
  text: string;
  reason: string;
}

interface DoneTarget {
  key: string; // "task:12" | "event:3" | "track:5" (propose@4)
  title: string;
  detail: string;
  track?: TrackRow;
}

/** A day an entry certainly says a track was kept (or how much was done): applied after the model answers. */
interface TrackTick {
  item_id: number;
  track: TrackRow;
  day: ISODate;
  amount: number | null;
  reason: string;
}

/** Something probable, to ask about: a done check in the inbox (propose@4). */
interface DoneCheck {
  item_id: number;
  target: DoneTarget;
  day: ISODate | null;
  state: "kept" | "slipped" | null;
  amount: number | null;
}

type MatchResult = EveningMatch & { certain: { item_id: number; target: DoneTarget; reason: string }[]; ticks: TrackTick[]; checks: DoneCheck[] };

interface EveningMatch {
  checked: number;
  matched: { item_id: number; target: string; title: string; reason: string }[];
  not_matched: { item_id: number; target: string; certainty: string; why_not: string }[];
  reason?: string;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The ids listed under `key` by the succeeded runs of this pass for an entry, under these rules. */
async function handled(entryId: number, label: string, key: "item_ids" | "done_item_ids"): Promise<Set<number>> {
  const runs = await db()
    .selectFrom("pipeline_runs")
    .select("output")
    .where("entry_id", "=", entryId)
    .where("pass", "=", "propose")
    .where("status", "=", "succeeded")
    .where("rule_version", "=", label)
    .execute();
  const ids = new Set<number>();
  for (const run of runs) for (const id of (run.output as Record<string, number[] | undefined>)[key] ?? []) ids.add(id);
  return ids;
}

async function activeItems(entryId: number): Promise<ExtractedItemRow[]> {
  return db()
    .selectFrom("extracted_items")
    .innerJoin("moments", "moments.id", "extracted_items.moment_id")
    .selectAll("extracted_items")
    .where("extracted_items.entry_id", "=", entryId)
    .where("extracted_items.active", "=", true)
    .where("moments.active", "=", true)
    .orderBy("extracted_items.id")
    .execute();
}

export async function propose(entryId: number, context: PassContext, options: { force?: boolean } = {}): Promise<PipelineRunRow | null> {
  const label = rulebookLabel(await fetchRulebook("propose", context.versions.propose));
  const items = await activeItems(entryId);

  const proposedBefore = options.force ? new Set<number>() : await handled(entryId, label, "item_ids");
  const matchedBefore = options.force ? new Set<number>() : await handled(entryId, label, "done_item_ids");
  const intentions = items.filter((item) => item.kind === "intention" && !proposedBefore.has(item.id));
  const done = items.filter((item) => !matchedBefore.has(item.id) && (item.kind === "accomplishment" || (item.kind === "event" && item.details.tense === "past")));
  if (intentions.length === 0 && done.length === 0) return null;

  const entry = await findEntry(entryId);
  const timeZone = await ownerTimeZone();
  const now = new Date();
  const today = dayIn(timeZone, now);
  const input = {
    occurred_on: entry.occurred_on,
    today,
    time_zone: timeZone,
    intentions: intentions.map((item) => ({ id: item.id, text: item.text, details: item.details })),
    done: done.map((item) => ({ id: item.id, text: item.text })),
  };

  return recordRun(context, { pass: "propose", entryId, input }, async (run, rulebook) => {
    // The model is asked first, so a provider outage leaves nothing half-written.
    const evening = await eveningMatch(entry, done, { timeZone, today }, rulebook);
    if (evening.paused) context.onBudgetReached?.(evening.paused);

    if (options.force) {
      // A forced re-run starts over: what was still waiting from this entry is withdrawn and proposed afresh.
      await db()
        .updateTable("suggestions")
        .set({ status: "withdrawn", decided_at: now, updated_at: now })
        .where("entry_id", "=", entryId)
        .where("status", "=", "pending")
        // Track offers too, whichever version runs now: they are proposed afresh, or (before propose@3) not at all.
        // Done checks too (only propose@4 makes them): they are asked afresh.
        .where("kind", "in", ["task", "reminder", "schedule_block", "goal", "track", "done_check"])
        .execute();
    }

    const skipped: Skipped[] = [];
    const planned: Planned[] = [];
    for (const item of intentions) {
      const plan = planFor(item, entry, { timeZone, today, now }, rulebook);
      if ("reason" in plan) skipped.push({ item_id: item.id, text: item.text, reason: plan.reason });
      else planned.push(plan);
    }
    // A wish offered as a track is not counted toward a goal from this entry as well (propose@3).
    const offered = new Set(planned.filter((plan) => plan.kind === "track").map((plan) => plan.item.id));
    for (const goal of await goals(intentions.filter((item) => !offered.has(item.id)), entry, today, rulebook)) planned.push(goal);

    const proposed: Record<string, unknown>[] = [];
    for (const plan of planned) {
      const duplicate = await duplicateOf(plan, proposed, rulebook, entryId);
      if (duplicate) {
        skipped.push({ item_id: plan.item.id, text: plan.title, reason: `already ${duplicate}` });
        continue;
      }
      const row = await db()
        .insertInto("suggestions")
        .values({
          kind: plan.kind,
          title: plan.title,
          quote: plan.item.quote,
          moment_id: plan.item.moment_id,
          entry_id: entryId,
          extracted_item_id: plan.item.id,
          entity_id: plan.entity_id ?? null,
          proposal: json(plan.proposal),
          pipeline_run_id: run.id,
          rule_version: label,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      proposed.push({ suggestion_id: row.id, item_id: plan.item.id, kind: plan.kind, title: plan.title, proposal: plan.proposal });
    }

    const applied = await applyMatches(evening.match, done);
    const { certain: _certain, ticks, checks, ...matchRecord } = evening.match;
    const record: Record<string, unknown> = { ...matchRecord, matched: applied };
    if (tracksMatched(rulebook)) record.track_ticks = await applyTicks(ticks, done, today);
    if (doneChecksOn(rulebook)) record.done_checks = await askChecks(checks, done, entry, run.id, label);
    const outcome: Outcome = {
      output: {
        item_ids: intentions.map((item) => item.id),
        // Left unmatched for the budget, they are not counted as handled, so a retry matches them.
        done_item_ids: evening.paused ? [] : done.map((item) => item.id),
        proposed,
        skipped,
        evening_match: record,
      },
    };
    if (evening.accounting) Object.assign(outcome, evening.accounting);
    return outcome;
  });
}

// --- from an intention to a suggestion --------------------------------------------------

const STRENGTHS = ["weak", "normal", "strong"];

/** What one intention becomes, or why it becomes nothing. */
export function planFor(item: ExtractedItemRow, entry: Pick<EntryRow, "occurred_on">, clock: { timeZone: string; today: ISODate; now: Date }, rulebook: Rulebook): Planned | { reason: string } {
  const details = item.details as { action?: string; commitment?: string; strength?: string; when?: Partial<WhenWords> };
  const title = capitalise(squish(details.action || item.text)).replace(/[.!]+$/, "");
  const commitment = details.commitment || "need";
  const when = resolveWhen(details.when, entry.occurred_on);
  // From propose@3: something to be done regularly, or stopped, is offered as a track.
  const regular = regularIntention(item, commitment, details.when, rulebook);
  // A day said with a habit ("every day starting tomorrow") is when it starts, if it is still ahead.
  const startsOn = regular && !regular.stop && oneOffDay(details.when, regular) && when.date !== null && when.date > entry.occurred_on ? when.date : null;

  if (commitment === "wish" && !regular) return { reason: "a wish: counted toward a goal, not a task" };
  const maxAge = param(rulebook, "max_entry_age_days", 14);
  if (daysBetween(entry.occurred_on, clock.today) > maxAge) return { reason: `the entry is more than ${maxAge} days old` };
  if (STRENGTHS.indexOf(details.strength || "normal") < STRENGTHS.indexOf(param(rulebook, "min_strength", "normal"))) return { reason: "said in passing" };
  if (regular) return trackOffer(item, regular, title, when, startsOn, entry, clock, rulebook);

  const past = when.date !== null && when.date < clock.today;
  // From propose@2: a part of the day said for a task is kept in its notes, since a task has no time.
  const partNotes = param<Record<string, string> | null>(rulebook, "task_part_of_day_notes", null);
  const notes = (partNotes && when.part_of_day && partNotes[when.part_of_day]) || null;
  const task = (dueOn: ISODate | null): Planned => ({ item, kind: "task", title, proposal: { title, due_on: dueOn, notes: dueOn ? notes : null } });

  // From propose@2: a day that has passed by the time the entry is read (a page written days
  // ago) is still the day that was meant. Too late for a reminder or the schedule, so it becomes
  // a task due that day, rather than losing the date: only for a few days, and never for a plan
  // at a clock time (an appointment that is over is not a thing to do).
  const keepsPast =
    past &&
    param<boolean>(rulebook, "past_day_keeps_date", false) === true &&
    daysBetween(when.date!, clock.today) <= param(rulebook, "past_day_max_days", 3) &&
    commitment !== "promise" &&
    !(commitment === "plan" && when.time);
  if (keepsPast) return task(when.date);
  // From propose@2: a deadline for a day ("by Friday", "before the wedding") is a task due by
  // then, never something planned on that day. A deadline at a clock time keeps v1's handling.
  if (when.deadline && when.date && !when.time && param<boolean>(rulebook, "deadline_becomes_task", false) === true && (commitment === "plan" || commitment === "need")) return task(when.date);

  // A reminder needs an instant: the day, and the time said or the default hour for that part of the day.
  const hours = param<Record<string, string>>(rulebook, "part_of_day_times", { morning: "09:00", afternoon: "14:00", evening: "18:00" });
  const remindAt = (date: ISODate): Date => instantIn(clock.timeZone, date, when.time ?? (when.part_of_day ? hours[when.part_of_day] : undefined) ?? param(rulebook, "default_reminder_time", "09:00"));
  const reminder = (date: ISODate): Planned | null => {
    const at = remindAt(date);
    if (at.getTime() <= clock.now.getTime()) return null;
    return { item, kind: "reminder", title, proposal: { title, remind_at: at.toISOString() } };
  };

  if (commitment === "reminder_request") {
    // "Remind me to..." with no time is a task: there is nothing to ring a bell at.
    return (when.date && !past ? reminder(when.date) : null) ?? task(null);
  }
  if (commitment === "promise") {
    // A promise to someone gets a nudge even when no time was said.
    const date = when.date && !past ? when.date : addDays(clock.today, param(rulebook, "promise_default_days", 1));
    return reminder(date) ?? task(null);
  }
  if (when.date && when.time && !past) {
    // A plan at a time goes on the schedule; something you need to do at a time gets a reminder.
    if (commitment === "plan") return { item, kind: "schedule_block", title, proposal: { title, date: when.date, start_time: when.time, end_time: null, part_of_day: null } };
    return reminder(when.date) ?? task(when.date);
  }
  if (commitment === "plan" && when.date && when.precision === "day") {
    if (past) return { reason: "that day has passed" };
    return { item, kind: "schedule_block", title, proposal: { title, date: when.date, start_time: null, end_time: null, part_of_day: when.part_of_day } };
  }
  // "I should", "I need to", "I keep meaning to", or a plan with no particular day.
  return task(when.date && !past ? when.date : null);
}

// --- from an intention to a track offer (propose@3) --------------------------------------

const tracksOffered = (rulebook: Rulebook): boolean => param<boolean>(rulebook, "track_offers", false) === true;

/** How often an intention is meant, when the rules offer it as a track: done regularly, or stopped. */
function regularIntention(item: ExtractedItemRow, commitment: string, words: Partial<WhenWords> | undefined, rulebook: Rulebook): Recurrence | null {
  if (!tracksOffered(rulebook)) return null;
  if (!param<string[]>(rulebook, "track_commitments", ["plan", "need", "wish", "promise"]).includes(commitment)) return null;
  const recurrence = item.details.recurrence as Recurrence | undefined;
  if (!recurrence || typeof recurrence !== "object") return null;
  // "Tomorrow I need to stop by the bank" is not a habit to stop: a one-off day cancels a stop.
  if (recurrence.stop === true) return oneOffDay(words, recurrence) ? null : recurrence;
  if (recurrence.pattern === "daily") return recurrence;
  if (recurrence.pattern === "weekly_days" && Array.isArray(recurrence.days_of_week) && recurrence.days_of_week.length > 0) return recurrence;
  if (recurrence.pattern === "times_per_week" && Number.isInteger(recurrence.times_per_week) && recurrence.times_per_week! >= 1 && recurrence.times_per_week! <= 7) return recurrence;
  return null;
}

const WEEKDAY_WORDS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/**
 * Whether the date words name one particular day ("tomorrow", "on the 3rd",
 * "next week", "tonight"). With a stop it makes a one-off ("Tomorrow I need to
 * stop by the bank" is not a habit to stop); with a habit it is the day it
 * starts, when that is ahead. A weekday is not a one-off when it is one of a
 * weekly habit's own days ("every Monday"), unless it is "next Monday".
 */
function oneOffDay(words: Partial<WhenWords> | undefined, recurrence: Recurrence): boolean {
  const day = String(words?.day ?? "").toLowerCase();
  if (!day) return false;
  const weekday = WEEKDAY_WORDS.indexOf(day) + 1;
  const next = String(words?.week ?? "").toLowerCase() === "next";
  if (weekday > 0 && !next && !recurrence.stop && recurrence.pattern === "weekly_days" && (recurrence.days_of_week ?? []).includes(weekday)) return false;
  return resolveWhen(words, "2000-01-03").date !== null;
}

/** Words that say to stop, left off an action to name the thing stopped: "Stop scrolling" is "Scrolling". */
const STOP_WORDS = /^(stop|quit|no more|cut out|give up|avoid|don't|do not|never again)\s+/i;
/** Words that say how often, left off an action when the model gave no title of its own. */
const OFTEN_WORDS = /\s*,?\s*(every (single )?(day|morning|evening|night|week)|each (day|morning|evening|night)|daily|nightly|\w+ times a week|twice a week|once a week|on (mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|weekdays|weekends)( and \w+)*)\b.*$/i;

const EARLIEST_START = "2000-01-01";

/**
 * The offer to start a track: daily for every day, weekly for set days or a
 * count a week, avoid for something to stop. It starts on a later day said
 * with it ("starting tomorrow"), otherwise on the entry's day, and it
 * is nudged at the time said, or at the hour of the part of the day said; an
 * avoid track is never nudged.
 */
function trackOffer(
  item: ExtractedItemRow,
  recurrence: Recurrence,
  action: string,
  when: ReturnType<typeof resolveWhen>,
  startsOn: ISODate | null,
  entry: Pick<EntryRow, "occurred_on">,
  clock: { today: ISODate },
  rulebook: Rulebook,
): Planned {
  const kind = recurrence.stop ? "avoid" : recurrence.pattern === "daily" ? "daily" : "weekly";
  const own = squish(String(recurrence.title ?? ""));
  const fallback = kind === "avoid" ? action.replace(STOP_WORDS, "") : action.replace(OFTEN_WORDS, "");
  // A track's title is at most 200 characters (the track rules); a longer one is cut at a word.
  const whole = capitalise(own || fallback || action).replace(/[.!]+$/, "");
  const title = whole.length <= 200 ? whole : whole.slice(0, 200).replace(/\s+\S*$/, "");
  const hours = param<Record<string, string>>(rulebook, "part_of_day_times", { morning: "09:00", afternoon: "14:00", evening: "18:00" });
  const nudge = kind === "avoid" ? null : (when.time ?? (when.part_of_day ? (hours[when.part_of_day] ?? null) : null));
  // A start the track rules accept: from 2000 on, and not more than a year ahead.
  const fits = (day: ISODate) => day >= EARLIEST_START && day <= addDays(clock.today, 366);
  const startedOn = startsOn && fits(startsOn) ? startsOn : fits(entry.occurred_on) ? entry.occurred_on : clock.today;
  const proposal: SuggestionProposal = {
    title,
    track_kind: kind,
    days_of_week: kind === "weekly" && recurrence.pattern === "weekly_days" ? [...recurrence.days_of_week!].sort((a, b) => a - b) : null,
    times_per_week: kind === "weekly" && recurrence.pattern === "times_per_week" ? recurrence.times_per_week : null,
    nudge_time: nudge,
    group_id: null,
    started_on: startedOn,
  };
  return { item, kind: "track", title, proposal };
}

/**
 * A wish that keeps coming back becomes a goal suggestion. A wish recurs when
 * enough separate entries, within the window, hold a wish about the same
 * interest or project, or a wish worded alike.
 */
async function goals(intentions: ExtractedItemRow[], entry: EntryRow, today: ISODate, rulebook: Rulebook): Promise<Planned[]> {
  const minEntries = param(rulebook, "goal_min_entries", 3);
  const windowDays = param(rulebook, "goal_window_days", 60);
  const similar = param(rulebook, "duplicate_similarity", 0.7);
  if (daysBetween(entry.occurred_on, today) > param(rulebook, "goal_max_entry_age_days", 60)) return [];
  const since = addDays(entry.occurred_on, -windowDays);

  const planned: Planned[] = [];
  const wishes = intentions.filter((item) => item.details.commitment === "wish");
  if (wishes.length === 0) return planned;

  const allWishes = await db()
    .selectFrom("extracted_items")
    .innerJoin("entries", "entries.id", "extracted_items.entry_id")
    .innerJoin("moments", "moments.id", "extracted_items.moment_id")
    .select(["extracted_items.id", "extracted_items.entry_id", "extracted_items.moment_id", "extracted_items.text", "extracted_items.details"])
    .where("extracted_items.kind", "=", "intention")
    .where("extracted_items.active", "=", true)
    .where("moments.active", "=", true)
    .where("entries.archived_at", "is", null)
    .where("entries.occurred_on", ">=", since)
    .where("entries.occurred_on", "<=", entry.occurred_on)
    .where(sql<boolean>`extracted_items.details->>'commitment' = 'wish'`)
    .execute();
  const actionOf = (wish: { text: string; details: Record<string, unknown> }) => String(wish.details.action || wish.text);

  for (const wish of wishes) {
    const title = capitalise(squish(actionOf(wish))).replace(/[.!]+$/, "");
    const firstStep = squish(String(wish.details.first_step ?? "")) || null;

    // The interests and projects this wish is about.
    const about = await db()
      .selectFrom("mentions")
      .innerJoin("entities", "entities.id", "mentions.entity_id")
      .select(["entities.id", "entities.name"])
      .where("mentions.moment_id", "=", wish.moment_id)
      .where("mentions.active", "=", true)
      .where("entities.kind", "in", ["interest", "project"])
      .execute();

    let recurring: { entity_id: number | null; entries: number } | null = null;
    let askedBefore = false;
    for (const entity of about) {
      const moments = await db().selectFrom("mentions").select("moment_id").where("entity_id", "=", entity.id).where("active", "=", true).execute();
      const momentIds = new Set(moments.map((row) => row.moment_id));
      const entries = new Set(allWishes.filter((other) => momentIds.has(other.moment_id)).map((other) => other.entry_id));
      if (entries.size < minEntries) continue;
      // A goal is proposed once per interest. Whatever you decided then stands.
      const asked = await db().selectFrom("suggestions").select("id").where("kind", "=", "goal").where("entity_id", "=", entity.id).where("status", "!=", "withdrawn").executeTakeFirst();
      if (asked) askedBefore = true;
      else recurring = { entity_id: entity.id, entries: entries.size };
      break;
    }
    if (askedBefore) continue;
    if (!recurring && about.length === 0) {
      const entries = new Set(allWishes.filter((other) => phraseSimilarity(actionOf(other), actionOf(wish)) >= similar).map((other) => other.entry_id));
      if (entries.size >= minEntries) recurring = { entity_id: null, entries: entries.size };
    }
    if (!recurring) continue;
    if (planned.some((goal) => phraseSimilarity(goal.title, title) >= similar)) continue;
    planned.push({ item: wish, kind: "goal", title, proposal: { title, first_step: firstStep }, entity_id: recurring.entity_id });
  }
  return planned;
}

/**
 * The same thing is not proposed twice. A suggestion duplicates another when
 * their titles are alike (see `phraseSimilarity`; the threshold is the
 * rulebook's `duplicate_similarity`) and, for reminders and schedule items,
 * they are for the same day. It is compared with what is waiting in the inbox,
 * with what you decided within the last `duplicate_window_days`, with your open
 * tasks and planned schedule, and with what this run has already proposed.
 */
async function duplicateOf(plan: Planned, proposedNow: Record<string, unknown>[], rulebook: Rulebook, entryId: number): Promise<string | null> {
  const threshold = param(rulebook, "duplicate_similarity", 0.7);
  const alike = (title: string) => phraseSimilarity(plan.title, title) >= threshold;
  if (plan.kind === "track") return trackDuplicateOf(plan, proposedNow, rulebook, entryId);
  const dayOf = (proposal: SuggestionProposal | Record<string, unknown>): string | null =>
    (proposal.date as string | null | undefined) ?? (typeof proposal.remind_at === "string" ? proposal.remind_at.slice(0, 10) : null) ?? null;
  const dated = plan.kind === "reminder" || plan.kind === "schedule_block";
  const sameDay = (other: Record<string, unknown>) => !dated || dayOf(other) === null || dayOf(other) === dayOf(plan.proposal);

  for (const other of proposedNow) {
    // A track offer is not the same thing as a task, however alike (propose@3 makes them; earlier versions never do).
    if (other.kind === "track") continue;
    if (alike(String(other.title)) && sameDay(other.proposal as Record<string, unknown>)) return "proposed from this entry";
  }

  const since = new Date(Date.now() - param(rulebook, "duplicate_window_days", 30) * 86_400_000);
  const suggestions = await db()
    .selectFrom("suggestions")
    .select(["id", "title", "status", "proposal", "kind"])
    .where("kind", "in", ["task", "reminder", "schedule_block", "goal"])
    .where((eb) => eb.or([eb("status", "=", "pending"), eb.and([eb("status", "in", ["accepted", "dismissed"]), eb("decided_at", ">", since)])]))
    .execute();
  for (const other of suggestions) {
    if ((plan.kind === "goal") !== (other.kind === "goal")) continue;
    if (alike(other.title) && sameDay(other.proposal)) return other.status === "pending" ? "waiting in the inbox" : `${other.status} before`;
  }
  if (plan.kind === "goal") return null;

  const tasks = await db().selectFrom("tasks").select("title").where("status", "=", "open").execute();
  if (tasks.some((task) => alike(task.title))) return "an open task";

  if (plan.kind === "schedule_block" && plan.proposal.date) {
    const events = await db().selectFrom("events").select("title").where("date", "=", plan.proposal.date).where("status", "=", "planned").execute();
    if (events.some((event) => alike(event.title))) return "on the schedule";
  }
  return null;
}

/**
 * A track offer is not made when a track with a title alike is active or
 * paused, or the same offer is waiting in the inbox or was accepted or
 * dismissed within `duplicate_window_days`, or this run has made it already.
 */
async function trackDuplicateOf(plan: Planned, proposedNow: Record<string, unknown>[], rulebook: Rulebook, entryId: number): Promise<string | null> {
  const threshold = param(rulebook, "duplicate_similarity", 0.7);
  const alike = (title: unknown) => typeof title === "string" && phraseSimilarity(plan.title, title) >= threshold;
  if (proposedNow.some((other) => other.kind === "track" && alike(other.title))) return "proposed from this entry";

  // What you already accepted from this entry, whatever it became, is not offered again beside it:
  // the same words, or a title alike (an entry read again under these rules).
  const accepted = await db()
    .selectFrom("suggestions")
    .select(["title", "quote", "decision"])
    .where("entry_id", "=", entryId)
    .where("status", "=", "accepted")
    .execute();
  if (accepted.some((other) => (other.quote !== null && other.quote === plan.item.quote) || alike(other.title) || alike(other.decision?.title))) return "accepted from this entry";

  // Offers waiting in the inbox (an archived entry's are not), or decided lately, by their title and
  // by the title of the track an accepted one made.
  const since = new Date(Date.now() - param(rulebook, "duplicate_window_days", 30) * 86_400_000);
  const offers = await db()
    .selectFrom("suggestions as s")
    .leftJoin("tracks as t", "t.suggestion_id", "s.id")
    .select(["s.title", "s.status", "s.decision", "t.title as track_title"])
    .where("s.kind", "=", "track")
    .where((eb) => eb.or([eb("s.status", "=", "pending"), eb.and([eb("s.status", "in", ["accepted", "dismissed"]), eb("s.decided_at", ">", since)])]))
    .where(sql<boolean>`(s.entry_id IS NULL OR EXISTS (SELECT 1 FROM entries e WHERE e.id = s.entry_id AND e.archived_at IS NULL))`)
    .execute();
  const offer = offers.find((other) => alike(other.title) || alike(other.decision?.title) || alike(other.track_title));
  if (offer) return offer.status === "pending" ? "waiting in the inbox" : `${offer.status} before`;

  const tracks = await db().selectFrom("tracks").select(["title", "status"]).where("status", "in", ["active", "paused"]).execute();
  const track = tracks.find((other) => alike(other.title));
  if (track) return track.status === "active" ? "an active track" : "a paused track";
  return null;
}

// --- the evening match ----------------------------------------------------------------

const tracksMatched = (rulebook: Rulebook): boolean => param<boolean>(rulebook, "track_matching", false) === true;
const doneChecksOn = (rulebook: Rulebook): boolean => param<boolean>(rulebook, "done_checks", false) === true;

/**
 * The day something done happened (propose@4): the day its date words point at,
 * counted from the entry's day, or the entry's day when none were said. A
 * weekday is the one just gone ("on Monday I went for a run"), not the next.
 * Null when the words name no single day ("last week").
 */
export function doneOn(item: Pick<ExtractedItemRow, "details">, occurredOn: ISODate): ISODate | null {
  const words = item.details.when as Partial<WhenWords> | undefined;
  const day = String(words?.day ?? "").toLowerCase();
  const resolved = resolveWhen(words, occurredOn);
  if (resolved.date === null) return day || String(words?.date_text ?? "").trim() ? null : occurredOn;
  if (resolved.precision !== "day") return null;
  let date = resolved.date;
  const next = String(words?.week ?? "").toLowerCase() === "next";
  if (date > occurredOn && !next && (WEEKDAY_WORDS.includes(day) || day === "weekend")) date = addDays(date, -7);
  return date;
}

const SHORT_DAYS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** How a track is described to the model: its shape, and its daily count or days. */
function trackDetail(track: TrackRow): string {
  const count = track.target_per_day !== null ? `, ${Number(track.target_per_day)}${track.unit ? ` ${track.unit}` : ""} a day` : "";
  if (track.kind === "avoid") return "avoid: a thing to stop";
  if (track.kind === "daily") return `daily${count}`;
  const days = track.days_of_week ? (track.days_of_week as number[]).map((day) => SHORT_DAYS[day]).join(", ") : `${track.times_per_week} times a week`;
  return `weekly, ${days}${count}`;
}

/**
 * Asks whether anything the entry says got done is one of your open tasks or
 * one of that day's planned items, and from propose@4 one of your tracks.
 * Only asks; `applyMatches`, `applyTicks` and `askChecks` act on it.
 */
async function eveningMatch(
  entry: EntryRow,
  done: ExtractedItemRow[],
  clock: { timeZone: string; today: ISODate },
  rulebook: Rulebook,
): Promise<{ match: MatchResult; accounting: Partial<Outcome> | null; paused?: string }> {
  const match: MatchResult = { checked: done.length, matched: [], not_matched: [], certain: [], ticks: [], checks: [] };
  if (done.length === 0) return { match, accounting: null };

  // An old entry, read now, says nothing about today's list.
  const maxAge = param(rulebook, "max_entry_age_days", 14);
  if (daysBetween(entry.occurred_on, clock.today) > maxAge) return { match: { ...match, reason: `the entry is more than ${maxAge} days old` }, accounting: null };

  // Tasks this very entry proposed are not candidates: saying you need to do something is not doing it.
  const open = await db()
    .selectFrom("tasks")
    .leftJoin("suggestions", "suggestions.id", "tasks.suggestion_id")
    .select(["tasks.id", "tasks.title", "tasks.due_on", "tasks.created_at"])
    .where("tasks.status", "=", "open")
    .where((eb) => eb.or([eb("suggestions.entry_id", "is", null), eb("suggestions.entry_id", "!=", entry.id)]))
    .orderBy("tasks.id", "desc")
    .limit(param(rulebook, "match_max_tasks", 80))
    .execute();
  // Nor is a task that did not exist yet on the day the entry is about.
  const tasks = open.filter((task) => dayIn(clock.timeZone, task.created_at) <= entry.occurred_on);
  const events = await db()
    .selectFrom("events")
    .select(["id", "title", "date", "start_time", "part_of_day"])
    .where("status", "=", "planned")
    .where("date", ">=", addDays(entry.occurred_on, -param(rulebook, "match_days_back", 1)))
    .where("date", "<=", entry.occurred_on)
    .orderBy("date")
    .execute();

  // From propose@4: active daily, weekly and avoid tracks. Never a goal: an entry does not close one.
  const withTracks = tracksMatched(rulebook);
  const tracks = withTracks ? await db().selectFrom("tracks").selectAll().where("status", "=", "active").where("kind", "in", ["daily", "weekly", "avoid"]).orderBy("id").execute() : [];

  const targets: DoneTarget[] = [
    ...tasks.map((task) => ({ key: `task:${task.id}`, title: task.title, detail: task.due_on ? `due ${task.due_on}` : "no due date" })),
    ...events.map((event) => ({ key: `event:${event.id}`, title: event.title, detail: [event.date, event.start_time ?? event.part_of_day ?? ""].filter(Boolean).join(" ") })),
    ...tracks.map((track) => ({ key: `track:${track.id}`, title: track.title, detail: trackDetail(track), track })),
  ];
  if (targets.length === 0) return { match: { ...match, reason: "nothing open to match against" }, accounting: null };
  if (!ai.available("llm", { use: "propose" })) return { match: { ...match, reason: "No language model is configured" }, accounting: null };

  const days = new Map(done.map((item) => [item.id, withTracks ? doneOn(item, entry.occurred_on) : null]));
  const input = [
    `Entry date: ${DAY_NAMES[weekdayOf(entry.occurred_on)]} ${entry.occurred_on}`,
    "",
    "What the entry says was done:",
    ...done.map((item, index) => {
      const line = `${index + 1}. ${item.text} (in the entry's words: "${squish(item.quote)}")`;
      if (!withTracks) return line;
      const day = days.get(item.id);
      return `${line} [day: ${day ? `${DAY_NAMES[weekdayOf(day)]} ${day}` : "not clear"}]`;
    }),
    "",
    withTracks ? "Open tasks, planned items and tracks:" : "Open tasks and planned items:",
    ...targets.map((target) => `${target.key} - ${target.title} (${target.detail})`),
  ].join("\n");

  // Over this month's budget nothing is matched now; these are matched on a retry.
  const stop = await budgetStop();
  if (stop) return { match: { ...match, reason: stop }, accounting: null, paused: stop };

  let result;
  try {
    result = await ai.for("llm", { use: "propose" }).json({
      instructions: param(rulebook, "match_instructions", "Match what was done to the open items it refers to."),
      input,
      schema: withTracks ? DONE_MATCH_SCHEMA_WITH_TRACKS : DONE_MATCH_SCHEMA,
      name: "done_match",
    });
  } catch (error) {
    if (error instanceof TransientError || !(error instanceof AiError)) throw error;
    // A model that cannot answer changes nothing on your list.
    return { match: { ...match, reason: error.message }, accounting: null };
  }

  interface Answer {
    target: DoneTarget;
    certainty: string;
    reason: string;
    amount: number | null;
    state: "kept" | "slipped" | null;
  }
  const minShared = param(rulebook, "match_min_similarity", 0.2);
  const asking = doneChecksOn(rulebook);
  const raw = Array.isArray(result.data.matches) ? (result.data.matches as Record<string, unknown>[]) : [];
  const byItem = new Map<number, Answer[]>();
  for (const answer of raw) {
    const item = done[Math.trunc(Number(answer.done)) - 1];
    const target = targets.find((candidate) => candidate.key === String(answer.target).trim());
    if (!item || !target) continue;
    const list = byItem.get(item.id) ?? [];
    const amount = typeof answer.amount === "number" && Number.isFinite(answer.amount) && answer.amount > 0 && answer.amount <= 1_000_000 ? answer.amount : null;
    const state = answer.state === "kept" || answer.state === "slipped" ? answer.state : null;
    list.push({ target, certainty: String(answer.certainty), reason: String(answer.reason ?? ""), amount, state });
    byItem.set(item.id, list);
  }

  const claimed = new Set<string>();
  const asked = new Set<string>();
  const ask = (item: ExtractedItemRow, answer: Answer, day: ISODate | null) => {
    const key = `${answer.target.key}@${day ?? ""}`;
    if (!asking || claimed.has(key) || asked.has(key)) return;
    asked.add(key);
    match.checks.push({ item_id: item.id, target: answer.target, day, state: answer.state, amount: answer.amount });
  };

  // Tracks a day was already marked on (by you or an entry): left as they are.
  const trackIds = tracks.map((track) => track.id);
  const marked = new Set<string>();
  if (trackIds.length > 0) {
    const allDays = [...new Set([...days.values()].filter((day): day is ISODate => day !== null))];
    if (allDays.length > 0) {
      for (const row of await db().selectFrom("track_days").select(["track_id", "day"]).where("track_id", "in", trackIds).where("day", "in", allDays).execute()) {
        marked.add(`track:${row.track_id}@${row.day}`);
      }
    }
  }
  const backDays = param(rulebook, "track_match_days_back", 7);

  for (const item of done) {
    const answers = (byItem.get(item.id) ?? []).filter((answer) => answer.certainty === "certain" || answer.certainty === "probable");
    const listed = answers.filter((answer) => !answer.target.track);
    const onTracks = answers.filter((answer) => answer.target.track);

    // Open tasks and planned items, as before propose@4; a probable one is asked about from propose@4.
    const certain = listed.filter((answer) => answer.certainty === "certain");
    for (const answer of listed.filter((other) => other.certainty !== "certain")) {
      match.not_matched.push({ item_id: item.id, target: answer.target.key, certainty: answer.certainty, why_not: "not certain" });
      ask(item, answer, null);
    }
    if (certain.length > 1) {
      // It could be either. An ambiguous match changes nothing.
      for (const answer of certain) match.not_matched.push({ item_id: item.id, target: answer.target.key, certainty: "certain", why_not: "matched more than one item" });
    } else if (certain.length === 1) {
      const [only] = certain as [Answer];
      // The model's word alone is not enough: the two must share some of their words.
      if (phraseSimilarity(`${item.text} ${item.quote}`, only.target.title) < minShared) {
        match.not_matched.push({ item_id: item.id, target: only.target.key, certainty: "certain", why_not: "shares too few words with it" });
      } else if (!claimed.has(only.target.key)) {
        // Said twice in one entry: once.
        claimed.add(only.target.key);
        match.certain.push({ item_id: item.id, target: only.target, reason: only.reason });
      }
    }

    // Tracks (propose@4), on the day it happened.
    const day = days.get(item.id) ?? null;
    const certainTracks = onTracks.filter((answer) => answer.certainty === "certain");
    for (const answer of onTracks) {
      const track = answer.target.track!;
      const notMatched = (why_not: string) => match.not_matched.push({ item_id: item.id, target: answer.target.key, certainty: answer.certainty, why_not });
      if (day === null) {
        notMatched("no single day said");
        continue;
      }
      const problem = entryMarkProblem(track, day, clock.today) ?? (day > entry.occurred_on ? "after the entry's day" : daysBetween(day, entry.occurred_on) > backDays ? `more than ${backDays} days before the entry` : null);
      if (problem) {
        notMatched(problem);
        continue;
      }
      const key = `${answer.target.key}@${day}`;
      if (marked.has(key)) {
        notMatched("that day is already marked");
        continue;
      }
      if (track.kind === "avoid") {
        // Never ticked by itself: a slip said is asked about. A kept day is kept
        // already (an avoid day counts as kept unless marked), so it asks nothing.
        if (answer.state === null) notMatched("an avoid track needs kept or slipped");
        else if (answer.state === "kept") notMatched("an avoid day is kept unless marked: nothing to ask");
        else {
          notMatched("an avoid track is only asked about");
          ask(item, answer, day);
        }
        continue;
      }
      const counted = track.target_per_day !== null;
      const sure =
        answer.certainty === "certain" &&
        certainTracks.length === 1 &&
        phraseSimilarity(`${item.text} ${item.quote}`, track.title) >= minShared &&
        (!counted || answer.amount !== null);
      if (!sure) {
        notMatched(answer.certainty !== "certain" ? "not certain" : certainTracks.length > 1 ? "matched more than one track" : counted && answer.amount === null ? "no amount said" : "shares too few words with it");
        ask(item, { ...answer, state: null, amount: counted ? answer.amount : null }, day);
        continue;
      }
      if (claimed.has(key)) continue; // said twice in one entry
      claimed.add(key);
      match.ticks.push({ item_id: item.id, track, day, amount: counted ? answer.amount : null, reason: answer.reason });
    }
  }
  // A check is not asked about what this entry ticked for certain.
  match.checks = match.checks.filter((check) => !claimed.has(`${check.target.key}@${check.day ?? ""}`) && !(check.target.track === undefined && claimed.has(check.target.key)));
  return { match, accounting: { provider: result.provider, model: result.model, usage: result.usage, cost_usd: result.cost_usd } };
}

/** Marks done what the entry certainly says is done, pointing each at the passage that says so. */
async function applyMatches(match: { certain: { item_id: number; target: DoneTarget; reason: string }[] }, done: ExtractedItemRow[]): Promise<EveningMatch["matched"]> {
  const applied: EveningMatch["matched"] = [];
  const now = new Date();
  for (const { item_id, target, reason } of match.certain) {
    const item = done.find((candidate) => candidate.id === item_id)!;
    const [type, id] = target.key.split(":") as ["task" | "event", string];
    if (await closeFromJournal(type, Number(id), item.moment_id, db(), now)) applied.push({ item_id, target: target.key, title: target.title, reason });
  }
  return applied;
}

/** Ticks the days the entry certainly says a track was kept (propose@4). Never over a marked day. */
async function applyTicks(ticks: TrackTick[], done: ExtractedItemRow[], today: ISODate): Promise<Record<string, unknown>[]> {
  const applied: Record<string, unknown>[] = [];
  for (const tick of ticks) {
    const item = done.find((candidate) => candidate.id === tick.item_id)!;
    const row = await markDayFromEntry(tick.track, tick.day, { state: "kept", amount: tick.amount }, item.moment_id, today);
    if (!row) continue;
    applied.push({ item_id: tick.item_id, track_id: tick.track.id, track_day_id: row.id, day: tick.day, title: tick.track.title, state: row.state, amount: tick.amount, reason: tick.reason });
  }
  return applied;
}

const capitalLine = (text: string): string => capitalise(squish(text)).replace(/[.!]+$/, "");

/**
 * Leaves a done check in the inbox for each probable match (propose@4): to
 * confirm or dismiss. One per thing and day: not again while one is waiting,
 * nor again for the same words once decided.
 */
async function askChecks(checks: DoneCheck[], done: ExtractedItemRow[], entry: EntryRow, runId: number, label: string): Promise<Record<string, unknown>[]> {
  const made: Record<string, unknown>[] = [];
  for (const check of checks) {
    const item = done.find((candidate) => candidate.id === check.item_id)!;
    const [target, id] = check.target.key.split(":") as ["task" | "event" | "track", string];
    const targetId = Number(id);
    const same = await db()
      .selectFrom("suggestions")
      .select("id")
      .where("kind", "=", "done_check")
      .where("status", "!=", "withdrawn")
      .where(sql<boolean>`proposal->>'target' = ${target} AND (proposal->>'target_id')::bigint = ${targetId} AND coalesce(proposal->>'day', '') = ${check.day ?? ""}`)
      .where((eb) => eb.or([eb("status", "=", "pending"), eb("extracted_item_id", "=", item.id)]))
      .executeTakeFirst();
    if (same) continue;
    const proposal: SuggestionProposal = { target, target_id: targetId, target_title: check.target.title, day: check.day };
    if (target === "track") {
      if (check.target.track!.kind === "avoid") proposal.state = check.state;
      else if (check.target.track!.target_per_day !== null) proposal.amount = check.amount;
    }
    const title = capitalLine(item.text);
    const row = await db()
      .insertInto("suggestions")
      .values({
        kind: "done_check",
        title,
        quote: item.quote,
        moment_id: item.moment_id,
        entry_id: entry.id,
        extracted_item_id: item.id,
        proposal: json(proposal),
        pipeline_run_id: runId,
        rule_version: label,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    made.push({ suggestion_id: row.id, item_id: item.id, target: check.target.key, day: check.day });
  }
  return made;
}
