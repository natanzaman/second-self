import { ENTITY_KINDS, ITEM_KINDS } from "@second-self/shared";
import { DAY_WORDS } from "../domain/when";

// JSON shapes the language model must return for the phase 2 passes, shared by
// every provider. Strict structured output wants every field present, so "none"
// is an empty string, false, or 0.

const text = { type: "string" } as const;

/** Date and time words, classified. The calendar arithmetic is done in code (domain/when.ts). */
const WHEN = {
  type: "object",
  properties: {
    words: text,
    day: { type: "string", enum: [...DAY_WORDS] },
    week: { type: "string", enum: ["", "this", "next"] },
    date_text: text,
    time: text,
    part_of_day: { type: "string", enum: ["", "morning", "afternoon", "evening", "night"] },
    deadline: { type: "boolean" },
  },
  required: ["words", "day", "week", "date_text", "time", "part_of_day", "deadline"],
  additionalProperties: false,
} as const;

/** From extract@2: the same, and whether it must be done before the day named rather than on it. */
const WHEN_WITH_BEFORE = {
  ...WHEN,
  properties: { ...WHEN.properties, before: { type: "boolean" } },
  required: [...WHEN.required, "before"],
} as const;

/** From extract@3: how often an intention is meant to be done, or that it is something to stop. */
const RECURRENCE = {
  type: "object",
  properties: {
    pattern: { type: "string", enum: ["none", "daily", "weekly_days", "times_per_week"] },
    weekdays: { type: "array", items: { type: "string", enum: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] } },
    times_per_week: { type: "integer" },
    stop: { type: "boolean" },
    title: text,
  },
  required: ["pattern", "weekdays", "times_per_week", "stop", "title"],
  additionalProperties: false,
} as const;

/** Pass 3: what each moment holds, with the date words in the shape given, and from extract@3 how often. */
const extraction = <When extends object>(when: When, recurrence?: typeof RECURRENCE) => ({
  type: "object",
  properties: {
    extractions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          moment: { type: "integer" },
          mentions: {
            type: "array",
            items: {
              type: "object",
              properties: {
                surface: text,
                kind: { type: "string", enum: [...ENTITY_KINDS] },
                name: text,
                relation: text,
                quote: text,
              },
              required: ["surface", "kind", "name", "relation", "quote"],
              additionalProperties: false,
            },
          },
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                kind: { type: "string", enum: [...ITEM_KINDS] },
                text,
                quote: text,
                action: text,
                commitment: { type: "string", enum: ["", "plan", "need", "wish", "promise", "reminder_request"] },
                strength: { type: "string", enum: ["", "strong", "normal", "weak"] },
                person: text,
                tense: { type: "string", enum: ["", "past", "present", "future"] },
                first_step: text,
                when,
                ...(recurrence ? { recurrence } : {}),
              },
              required: ["kind", "text", "quote", "action", "commitment", "strength", "person", "tense", "first_step", "when", ...(recurrence ? ["recurrence"] : [])],
              additionalProperties: false,
            },
          },
        },
        required: ["moment", "mentions", "items"],
        additionalProperties: false,
      },
    },
  },
  required: ["extractions"],
  additionalProperties: false,
}) as const;

/** Pass 3 under extract@1. */
export const EXTRACTION_SCHEMA = extraction(WHEN);
/** Pass 3 from extract@2 on: the date words can also say "before". */
export const EXTRACTION_SCHEMA_WITH_BEFORE = extraction(WHEN_WITH_BEFORE);
/** Pass 3 from extract@3 on: as extract@2, and how often an intention is meant, or that it is a stop. */
export const EXTRACTION_SCHEMA_WITH_RECURRENCE = extraction(WHEN_WITH_BEFORE, RECURRENCE);

/** Pass 4: whether an unclear mention is someone or something already known. */
export const RESOLUTION_SCHEMA = {
  type: "object",
  properties: {
    decisions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          mention: { type: "integer" },
          decision: { type: "string", enum: ["same", "new", "unclear"] },
          entity_id: { type: "integer" },
          reason: text,
        },
        required: ["mention", "decision", "entity_id", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["decisions"],
  additionalProperties: false,
} as const;

/** Pass 5: the sheet for each person, place, project or interest. */
export const SUMMARIES_SCHEMA = {
  type: "object",
  properties: {
    summaries: {
      type: "array",
      items: {
        type: "object",
        properties: { entity_id: { type: "integer" }, summary: text },
        required: ["entity_id", "summary"],
        additionalProperties: false,
      },
    },
  },
  required: ["summaries"],
  additionalProperties: false,
} as const;

/** Pass 7, the evening match: which open task or planned item something done refers to. */
export const DONE_MATCH_SCHEMA = {
  type: "object",
  properties: {
    matches: {
      type: "array",
      items: {
        type: "object",
        properties: {
          done: { type: "integer" },
          target: text,
          certainty: { type: "string", enum: ["certain", "probable", "no"] },
          reason: text,
        },
        required: ["done", "target", "certainty", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["matches"],
  additionalProperties: false,
} as const;

/**
 * Pass 7 from propose@4: as DONE_MATCH_SCHEMA, with the amount said in a
 * counted track's unit (or null) and, for an avoid track, whether the day was
 * kept or slipped ("" otherwise).
 */
export const DONE_MATCH_SCHEMA_WITH_TRACKS = {
  type: "object",
  properties: {
    matches: {
      type: "array",
      items: {
        type: "object",
        properties: {
          done: { type: "integer" },
          target: text,
          certainty: { type: "string", enum: ["certain", "probable", "no"] },
          amount: { type: ["number", "null"] },
          state: { type: "string", enum: ["kept", "slipped", ""] },
          reason: text,
        },
        required: ["done", "target", "certainty", "amount", "state", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["matches"],
  additionalProperties: false,
} as const;
