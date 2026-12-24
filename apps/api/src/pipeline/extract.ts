import { ENTITY_KINDS, ITEM_KINDS, type EntityKind, type ItemKind } from "@second-self/shared";
import { ai } from "../ai";
import { EXTRACTION_SCHEMA, EXTRACTION_SCHEMA_WITH_BEFORE, EXTRACTION_SCHEMA_WITH_RECURRENCE } from "../ai/extraction-schemas";
import { db, json } from "../db";
import type { MomentRow, PipelineRunRow, Rulebook } from "../db/schema";
import { findEntry } from "../domain/entries";
import { ownerTimeZone, supersedeMoments, supersedeStale } from "../domain/extraction";
import { fetchRulebook, param, rulebookLabel } from "../domain/rulebooks";
import { squish } from "../domain/text";
import { resolveWhen, weekdayOf, type WhenWords } from "../domain/when";
import { recordRun, totalCost, type PassContext } from "./pass";

// Pass 3. Reads each moment and pulls out what it holds: the people, places,
// projects and interests mentioned, and the events, accomplishments, intentions
// and self-descriptions in it. Every item carries the exact quote it came from,
// and that is checked here: a quote that is not in the moment's text is dropped.
//
// Mentions are not attached to anyone yet. They are left in the run's output
// for the resolve pass, which decides who or what each one is.

/** A mention as extraction leaves it: the words used, not yet matched to an entity. */
export interface MentionCandidate {
  moment_id: number;
  /** The words used: "my sister". */
  surface: string;
  kind: EntityKind;
  /** A proper name, when one was given. */
  name: string;
  /** Who a person is to you, when it was said: "sister". */
  relation: string;
  quote: string;
  /** Where the surface sits in the moment's text. */
  start_char: number;
  end_char: number;
}

export interface ExtractOutput {
  moment_ids: number[];
  mentions: MentionCandidate[];
  items: { id: number; moment_id: number; kind: ItemKind; text: string; quote: string; details: Record<string, unknown> }[];
  /** What the model returned that could not be kept, and why. */
  dropped: { moment_id: number | null; what: string; text: string; reason: string }[];
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const PRONOUNS = new Set(["i", "me", "my", "myself", "we", "us", "he", "him", "she", "her", "they", "them", "it", "you", "someone", "somebody", "everyone", "people"]);

/** The entry's live moments, in reading order. */
export async function activeMomentsOf(entryId: number): Promise<MomentRow[]> {
  return db()
    .selectFrom("moments")
    .innerJoin("assets", "assets.id", "moments.asset_id")
    .selectAll("moments")
    .where("moments.entry_id", "=", entryId)
    .where("moments.active", "=", true)
    .orderBy("assets.position")
    .orderBy("assets.id")
    .orderBy("moments.position")
    .execute();
}

/** The moments a succeeded run of this pass already covered under these rules. */
async function covered(entryId: number, label: string): Promise<Set<number>> {
  const runs = await db()
    .selectFrom("pipeline_runs")
    .select("output")
    .where("entry_id", "=", entryId)
    .where("pass", "=", "extract")
    .where("status", "=", "succeeded")
    .where("rule_version", "=", label)
    .execute();
  const ids = new Set<number>();
  for (const run of runs) for (const id of (run.output as Partial<ExtractOutput>).moment_ids ?? []) ids.add(id);
  return ids;
}

export async function extract(entryId: number, context: PassContext, options: { force?: boolean } = {}): Promise<PipelineRunRow | null> {
  // Whatever was read out of moments that have since been replaced steps aside first.
  await supersedeStale(entryId);

  const label = rulebookLabel(await fetchRulebook("extract", context.versions.extract));
  const moments = await activeMomentsOf(entryId);
  const done = options.force ? new Set<number>() : await covered(entryId, label);
  const pending = moments.filter((moment) => !done.has(moment.id));
  if (pending.length === 0) return null;

  if (!ai.available("llm", { use: "extract" })) {
    // Say so once per entry rather than on every run.
    const said = await db().selectFrom("pipeline_runs").select("id").where("entry_id", "=", entryId).where("pass", "=", "extract").where("status", "=", "skipped").executeTakeFirst();
    if (said) return null;
  }

  const entry = await findEntry(entryId);
  const timeZone = await ownerTimeZone();
  const input = {
    occurred_on: entry.occurred_on,
    time_zone: timeZone,
    moments: pending.map((moment) => ({ id: moment.id, text: moment.text })),
  };

  return recordRun(context, { pass: "extract", entryId, input }, async (run, rulebook) => {
    if (!ai.available("llm", { use: "extract" })) return { output: { reason: "No language model is configured" }, status: "skipped" };

    const llm = ai.for("llm", { use: "extract" });
    const usage: Record<string, number> = {};
    const costs: (number | null)[] = [];
    let provider = llm.provider;
    let model = llm.model;
    const output: ExtractOutput = { moment_ids: pending.map((moment) => moment.id), mentions: [], items: [], dropped: [] };
    const found: { moment: MomentRow; kind: ItemKind; text: string; quote: string; details: Record<string, unknown> }[] = [];

    // From extract@2 the date words can say "before" (due before the day named, not on it).
    // From extract@3 an intention also says how often it is meant, or that it is a stop.
    const recurrence = param<boolean>(rulebook, "recurrence", false) === true;
    const schema = recurrence ? EXTRACTION_SCHEMA_WITH_RECURRENCE : param<boolean>(rulebook, "when_before", false) === true ? EXTRACTION_SCHEMA_WITH_BEFORE : EXTRACTION_SCHEMA;
    const stretches = windows(pending, rulebook);
    const reuse = stretches.length > 1; // the same instructions go out with every stretch
    for (const window of stretches) {
      const result = await llm.json({ instructions: rulebook.instructions, input: prompt(window, entry.occurred_on), schema, name: "extraction", ...(reuse && { reuse }) });
      provider = result.provider;
      model = result.model;
      for (const [key, value] of Object.entries(result.usage)) usage[key] = (usage[key] ?? 0) + Math.trunc(Number(value) || 0);
      costs.push(result.cost_usd);
      read(result.data, window, entry.occurred_on, output, found, { recurrence });
    }

    await db()
      .transaction()
      .execute(async (tx) => {
        // A re-run replaces what an earlier run read out of the same moments.
        await supersedeMoments(output.moment_ids, { items: true }, tx);
        for (const item of found) {
          const row = await tx
            .insertInto("extracted_items")
            .values({ moment_id: item.moment.id, entry_id: entryId, pipeline_run_id: run.id, kind: item.kind, text: item.text, quote: item.quote, details: json(item.details) })
            .returning("id")
            .executeTakeFirstOrThrow();
          output.items.push({ id: row.id, moment_id: item.moment.id, kind: item.kind, text: item.text, quote: item.quote, details: item.details });
        }
      });

    return { output, provider, model, usage, cost_usd: totalCost(costs) };
  });
}

/** Long entries are read a stretch of moments at a time. */
function windows(moments: MomentRow[], rulebook: Rulebook): MomentRow[][] {
  const maxMoments = param(rulebook, "window_moments", 24);
  const maxChars = param(rulebook, "window_chars", 9000);
  const result: MomentRow[][] = [];
  let current: MomentRow[] = [];
  let chars = 0;
  for (const moment of moments) {
    if (current.length > 0 && (current.length >= maxMoments || chars + moment.text.length > maxChars)) {
      result.push(current);
      current = [];
      chars = 0;
    }
    current.push(moment);
    chars += moment.text.length;
  }
  if (current.length > 0) result.push(current);
  return result;
}

function prompt(moments: MomentRow[], occurredOn: string): string {
  const numbered = moments.map((moment, index) => `[${index + 1}]\n${moment.text}`).join("\n\n");
  return `Entry date: ${DAY_NAMES[weekdayOf(occurredOn)]} ${occurredOn}\n\nMoments:\n\n${numbered}`;
}

type Raw = Record<string, unknown>;
const asArray = (value: unknown): Raw[] => (Array.isArray(value) ? (value.filter((item) => item && typeof item === "object") as Raw[]) : []);
const asText = (value: unknown): string => (typeof value === "string" ? squish(value) : "");

/** Checks what the model returned against the moments' own text and keeps what holds up. */
function read(
  data: Raw,
  moments: MomentRow[],
  occurredOn: string,
  output: ExtractOutput,
  found: { moment: MomentRow; kind: ItemKind; text: string; quote: string; details: Record<string, unknown> }[],
  options: { recurrence?: boolean } = {},
): void {
  for (const extraction of asArray(data.extractions)) {
    const moment = moments[Math.trunc(Number(extraction.moment)) - 1];
    if (!moment) {
      output.dropped.push({ moment_id: null, what: "moment", text: String(extraction.moment), reason: "no such moment" });
      continue;
    }

    const seen = new Set<string>();
    for (const mention of asArray(extraction.mentions)) {
      const surface = asText(mention.surface);
      const kind = mention.kind as EntityKind;
      const drop = (reason: string) => output.dropped.push({ moment_id: moment.id, what: "mention", text: surface, reason });

      if (!surface || !ENTITY_KINDS.includes(kind)) {
        drop("no surface or unknown kind");
        continue;
      }
      if (PRONOUNS.has(surface.toLowerCase())) {
        drop("a pronoun, not a mention");
        continue;
      }
      const quote = locate(moment.text, asText(mention.quote));
      // The words used must be in the moment: inside the quote when there is one, anywhere in it otherwise.
      const where = (quote && locate(moment.text.slice(quote.start, quote.end), surface, quote.start)) || locate(moment.text, surface);
      if (!where) {
        drop("the words are not in the moment");
        continue;
      }
      const key = `${kind}:${surface.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      output.mentions.push({
        moment_id: moment.id,
        surface: moment.text.slice(where.start, where.end),
        kind,
        name: asText(mention.name),
        relation: asText(mention.relation).toLowerCase(),
        // A quote that could not be found is replaced by the sentence around the words themselves.
        quote: quote ? moment.text.slice(quote.start, quote.end) : sentenceAround(moment.text, where.start, where.end),
        start_char: where.start,
        end_char: where.end,
      });
    }

    for (const item of asArray(extraction.items)) {
      const kind = item.kind as ItemKind;
      const text = asText(item.text);
      const drop = (reason: string) => output.dropped.push({ moment_id: moment.id, what: kind || "item", text: text || asText(item.quote), reason });

      if (!ITEM_KINDS.includes(kind) || !text) {
        drop("no text or unknown kind");
        continue;
      }
      const quote = locate(moment.text, asText(item.quote));
      if (!quote) {
        drop("the quote is not in the moment");
        continue;
      }

      const when = whenWords(item.when);
      const details: Record<string, unknown> = {};
      if (kind === "intention") {
        details.action = asText(item.action) || text;
        details.commitment = asText(item.commitment) || "need";
        details.strength = asText(item.strength) || "normal";
        details.person = asText(item.person);
        details.first_step = asText(item.first_step);
        // Only asked for from extract@3 on, so earlier records keep their shape.
        if (options.recurrence) details.recurrence = recurrenceOf(item.recurrence);
      } else if (kind === "event" || kind === "accomplishment") {
        details.tense = asText(item.tense) || (kind === "accomplishment" ? "past" : "");
        details.person = asText(item.person);
      }
      if (kind !== "self_description") {
        details.when = when;
        // Kept for the record. Anything that acts on a date resolves it again from `when`.
        details.resolved = resolveWhen(when, occurredOn);
      }
      found.push({ moment, kind, text, quote: moment.text.slice(quote.start, quote.end), details });
    }
  }
}

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/**
 * How often an intention is meant to be done, as extract@3 classifies it, kept
 * only when it holds together: set days need at least one day, a count a week
 * is 1 to 7, and all seven days are every day. Anything else is "none".
 */
export function recurrenceOf(value: unknown): Recurrence {
  const raw = (value && typeof value === "object" ? value : {}) as Raw;
  const pattern = asText(raw.pattern).toLowerCase();
  const stop = raw.stop === true;
  const title = asText(raw.title);
  const none: Recurrence = { pattern: "none", days_of_week: null, times_per_week: null, stop, title: stop ? title : "" };
  if (pattern === "daily") return { pattern: "daily", days_of_week: null, times_per_week: null, stop, title };
  if (pattern === "weekly_days") {
    const named = Array.isArray(raw.weekdays) ? raw.weekdays.map((day) => WEEKDAYS.indexOf(asText(day).toLowerCase()) + 1).filter((day) => day > 0) : [];
    const days = [...new Set(named)].sort((a, b) => a - b);
    if (days.length === 7) return { pattern: "daily", days_of_week: null, times_per_week: null, stop, title };
    if (days.length > 0) return { pattern: "weekly_days", days_of_week: days, times_per_week: null, stop, title };
    return none;
  }
  if (pattern === "times_per_week") {
    const times = Number(raw.times_per_week);
    if (Number.isInteger(times) && times >= 1 && times <= 7) return { pattern: "times_per_week", days_of_week: null, times_per_week: times, stop, title };
  }
  return none;
}

/** extract@3's record of how often an intention is meant (details.recurrence). */
export interface Recurrence {
  pattern: "none" | "daily" | "weekly_days" | "times_per_week";
  /** ISO weekdays, 1 Monday .. 7 Sunday, for weekly_days. */
  days_of_week: number[] | null;
  times_per_week: number | null;
  /** Something to stop: "no more coffee after 2". */
  stop: boolean;
  /** What is done without how often ("Read 10 pages"), or for a stop the thing stopped ("Coffee after 2"). */
  title: string;
}

function whenWords(value: unknown): WhenWords {
  const raw = (value && typeof value === "object" ? value : {}) as Raw;
  const when: WhenWords = {
    words: asText(raw.words),
    day: asText(raw.day).toLowerCase(),
    week: asText(raw.week).toLowerCase(),
    date_text: asText(raw.date_text),
    time: asText(raw.time),
    part_of_day: asText(raw.part_of_day).toLowerCase(),
    deadline: raw.deadline === true,
  };
  // Only asked for from extract@2 on, so extract@1's records keep their shape.
  if (raw.before === true) when.before = true;
  return when;
}

// --- finding the model's words in the moment's own text -------------------------------

/** Characters a model tends to swap for a plainer one. Each maps to exactly one character. */
const FOLD: Record<string, string> = { "’": "'", "‘": "'", "“": '"', "”": '"', "–": "-", "—": "-", " ": " " };

/** The text with whitespace runs collapsed and look-alike characters folded, and where each character came from. */
function normalise(text: string): { text: string; map: number[] } {
  let out = "";
  const map: number[] = [];
  let space = true; // swallow leading whitespace
  for (let index = 0; index < text.length; index++) {
    const char = FOLD[text[index]!] ?? text[index]!;
    if (/\s/.test(char)) {
      if (!space) {
        out += " ";
        map.push(index);
      }
      space = true;
    } else {
      out += char;
      map.push(index);
      space = false;
    }
  }
  if (out.endsWith(" ")) {
    out = out.slice(0, -1);
    map.pop();
  }
  return { text: out, map };
}

/**
 * Where a quote sits in a text, as offsets into the text itself. Only spacing,
 * letter case, look-alike punctuation, and quotation marks or an ellipsis
 * wrapped around the quote are forgiven; the words must be the text's own.
 */
export function locate(text: string, quote: string, offset = 0): { start: number; end: number } | null {
  const haystack = normalise(text);
  const attempts = [quote, quote.replace(/^["'“”‘’…. ]+|(["'“”‘’… ]|\.{3})+$/g, "")];
  for (const attempt of attempts) {
    const needle = normalise(attempt).text;
    if (!needle) continue;
    const at = wholeWords(haystack.text, needle) ?? wholeWords(haystack.text.toLowerCase(), needle.toLowerCase());
    if (at === null) continue;
    return { start: offset + haystack.map[at]!, end: offset + haystack.map[at + needle.length - 1]! + 1 };
  }
  return null;
}

/** The first place the needle appears as whole words: "Tom" is not found in "tomorrow". */
function wholeWords(haystack: string, needle: string): number | null {
  const wordChar = /[\p{L}\p{N}]/u;
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) {
    const before = at > 0 ? haystack[at - 1]! : " ";
    const after = at + needle.length < haystack.length ? haystack[at + needle.length]! : " ";
    const startsClean = !wordChar.test(needle[0]!) || !wordChar.test(before);
    const endsClean = !wordChar.test(needle[needle.length - 1]!) || !wordChar.test(after);
    if (startsClean && endsClean) return at;
  }
  return null;
}

/** The sentence a stretch of text sits in. */
function sentenceAround(text: string, start: number, end: number): string {
  const before = text.slice(0, start);
  const from = Math.max(before.lastIndexOf(". "), before.lastIndexOf("? "), before.lastIndexOf("! "), before.lastIndexOf("\n")) + 1;
  const rest = text.slice(end);
  const stop = rest.search(/[.!?](\s|$)|\n/);
  return text.slice(from, stop < 0 ? text.length : end + stop + 1).trim();
}
