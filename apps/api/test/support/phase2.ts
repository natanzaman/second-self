import type { EntityKind, ItemKind, SuggestionKind, SuggestionProposal } from "@second-self/shared";
import { db, getPool, json } from "../../src/db";
import type { EntityRow, EntryRow, EventRow, ExtractedItemRow, MentionRow, MomentRow, ReminderRow, SuggestionRow, TaskRow } from "../../src/db/schema";

// Rows written directly, exactly as extraction would have written them, so the
// actions side can be tested without running any model.

/** Entities and links hang off nothing the shared reset truncates, so they are cleared here. */
export async function resetPhase2(): Promise<void> {
  await getPool().query("TRUNCATE links, entities RESTART IDENTITY CASCADE");
}

export interface Passage {
  entry: EntryRow;
  moment: MomentRow;
}

/** A typed entry with one moment holding the whole text. */
export async function passage(text: string, occurredOn = "2026-11-27"): Promise<Passage> {
  const entry = await db()
    .insertInto("entries")
    .values({ kind: "text", origin: "live", occurred_on: occurredOn, status: "ready", preview: text })
    .returningAll()
    .executeTakeFirstOrThrow();
  const asset = await db().insertInto("assets").values({ entry_id: entry.id, kind: "text", body: text, status: "transcribed" }).returningAll().executeTakeFirstOrThrow();
  const transcript = await db()
    .insertInto("transcripts")
    .values({ entry_id: entry.id, asset_id: asset.id, version: 1, source: "typed", text })
    .returningAll()
    .executeTakeFirstOrThrow();
  const moment = await db()
    .insertInto("moments")
    .values({ entry_id: entry.id, asset_id: asset.id, transcript_id: transcript.id, position: 0, start_char: 0, end_char: text.length, text })
    .returningAll()
    .executeTakeFirstOrThrow();
  return { entry, moment };
}

export async function entity(kind: EntityKind, name: string, values: { aliases?: string[]; relation?: string | null } = {}): Promise<EntityRow> {
  return db()
    .insertInto("entities")
    .values({ kind, name, aliases: json(values.aliases ?? []), relation: values.relation ?? null })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** One appearance of an entity in a passage. The surface must occur in the passage's text. */
export async function mention(of: EntityRow, at: Passage, surface = of.name): Promise<MentionRow> {
  const start = at.moment.text.indexOf(surface);
  return db()
    .insertInto("mentions")
    .values({
      entity_id: of.id,
      moment_id: at.moment.id,
      entry_id: at.entry.id,
      surface,
      quote: at.moment.text,
      start_char: start >= 0 ? start : null,
      end_char: start >= 0 ? start + surface.length : null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function item(kind: ItemKind, at: Passage, text: string, quote = at.moment.text): Promise<ExtractedItemRow> {
  return db().insertInto("extracted_items").values({ moment_id: at.moment.id, entry_id: at.entry.id, kind, text, quote }).returningAll().executeTakeFirstOrThrow();
}

export async function link(a: EntityRow, b: EntityRow, values: { strength?: number; together?: number; lastSeen?: string } = {}): Promise<void> {
  const [low, high] = a.id < b.id ? [a, b] : [b, a];
  await db()
    .insertInto("links")
    .values({ a_type: "entity", a_id: low.id, b_type: "entity", b_id: high.id, strength: values.strength ?? 0.5, together_count: values.together ?? 1, last_seen_on: values.lastSeen ?? null })
    .execute();
}

export async function suggestion(
  kind: SuggestionKind,
  title: string,
  values: { at?: Passage; quote?: string | null; proposal?: SuggestionProposal; entity?: EntityRow; status?: string; ruleVersion?: string } = {},
): Promise<SuggestionRow> {
  return db()
    .insertInto("suggestions")
    .values({
      kind,
      title,
      status: values.status ?? "pending",
      quote: values.quote === undefined ? (values.at?.moment.text ?? null) : values.quote,
      moment_id: values.at?.moment.id ?? null,
      entry_id: values.at?.entry.id ?? null,
      entity_id: values.entity?.id ?? null,
      proposal: json({ title, ...values.proposal }),
      rule_version: values.ruleVersion ?? "propose@1",
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export const reloadSuggestion = (id: number): Promise<SuggestionRow> => db().selectFrom("suggestions").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
export const reloadTask = (id: number): Promise<TaskRow> => db().selectFrom("tasks").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
export const reloadEvent = (id: number): Promise<EventRow> => db().selectFrom("events").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
export const reloadReminder = (id: number): Promise<ReminderRow> => db().selectFrom("reminders").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
export const reloadEntity = (id: number): Promise<EntityRow> => db().selectFrom("entities").selectAll().where("id", "=", id).executeTakeFirstOrThrow();

export async function rows(table: "tasks" | "events" | "reminders" | "suggestions" | "core_memories" | "evidence" | "entities" | "mentions" | "links" | "devices"): Promise<number> {
  const row = await db().selectFrom(table).select((eb) => eb.fn.countAll<string>().as("count")).executeTakeFirstOrThrow();
  return Number(row.count);
}
