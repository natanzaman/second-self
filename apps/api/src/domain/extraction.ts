import type { EntityKind } from "@second-self/shared";
import { sql } from "kysely";
import { db, json, type Db } from "../db";
import type { EntityRow } from "../db/schema";
import { squish } from "./text";
import { validTimeZone } from "./when";

// The write side of extraction: entities and what points at them. The pipeline
// passes call these; so can anything else that changes what counts (archiving
// an entry, merging two people).
//
// Nothing here deletes. Derived rows are superseded (`active = false`), a merged
// entity keeps its row and points at the one that survives, and pending
// suggestions whose source went away are withdrawn.

// --- words -----------------------------------------------------------------------

/** How a name is compared: case, spacing, edge punctuation and a leading article do not matter. */
export function nameKey(text: string): string {
  return squish(text)
    .toLowerCase()
    .replace(/^[\s"'“”‘’.,;:!?()[\]-]+|[\s"'“”‘’.,;:!?()[\]-]+$/g, "")
    .replace(/^(the|an?) (?=\S)/, "");
}

const STOPWORDS = new Set([
  "a", "an", "the", "to", "my", "me", "i", "it", "its", "of", "and", "or", "on", "in", "at", "for", "with", "about", "this", "that", "these", "those",
  "is", "be", "am", "are", "was", "were", "do", "did", "done", "get", "got", "go", "going", "will", "would", "should", "need", "have", "has", "had",
  "some", "up", "out", "so", "just", "really", "again", "finally", "today", "tomorrow", "tonight", "from", "into", "by", "we", "our", "us",
]);

/** A word reduced to something comparable: "emailed", "emailing" and "emails" all become "email". */
function stem(word: string): string {
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("es")) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/** The words that carry a phrase's meaning, stemmed, without the filler. */
export function contentTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const word of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!word || STOPWORDS.has(word)) continue;
    tokens.add(stem(word));
  }
  return tokens;
}

/**
 * How alike two phrases are, 0 to 1: the larger of the share of words they have
 * in common (Jaccard) and 0.9 times the share of the shorter phrase's words that
 * appear in the longer one. The second term lets "email the landlord" match
 * "email the landlord about the heating".
 */
export function phraseSimilarity(a: string, b: string): number {
  const left = contentTokens(a);
  const right = contentTokens(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  const jaccard = shared / (left.size + right.size - shared);
  const smaller = Math.min(left.size, right.size);
  // One shared word out of one is not evidence; containment only counts for phrases of two words or more.
  const containment = smaller >= 2 ? shared / smaller : 0;
  return Math.max(jaccard, containment * 0.9);
}

function editDistance(a: string, b: string): number {
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = previous[0]!;
    previous[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = previous[j]!;
      previous[j] = Math.min(above + 1, previous[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return previous[b.length]!;
}

/**
 * How alike two names are, 0 to 1. 1 for the same name; 0.9 when one name's
 * words are all in the other ("Dana" and "Dana Levi") or they share a stem
 * ("sailing" and "sail"); otherwise how few edits separate them.
 */
export function nameSimilarity(a: string, b: string): number {
  const left = nameKey(a);
  const right = nameKey(b);
  if (!left || !right) return 0;
  if (left === right) return 1;

  const leftWords = left.split(" ");
  const rightWords = right.split(" ");
  const [fewer, more] = leftWords.length <= rightWords.length ? [leftWords, rightWords] : [rightWords, leftWords];
  if (fewer.every((word) => more.includes(word))) return 0.9;
  if (leftWords.map(stem).join(" ") === rightWords.map(stem).join(" ")) return 0.9;

  return 1 - editDistance(left, right) / Math.max(left.length, right.length);
}

// --- the owner ---------------------------------------------------------------------

/** The owner's time zone, so "tomorrow at nine" means their nine. */
export async function ownerTimeZone(conn: Db = db()): Promise<string> {
  const owner = await conn.selectFrom("users").select("time_zone").orderBy("id").limit(1).executeTakeFirst();
  return validTimeZone(owner?.time_zone);
}

// --- entities ------------------------------------------------------------------------

/** An entity as it stands now: a merged one is followed to the one that survives. */
export async function liveEntity(id: number, conn: Db = db()): Promise<EntityRow | null> {
  let entity = await conn.selectFrom("entities").selectAll().where("id", "=", id).executeTakeFirst();
  for (let hops = 0; entity?.merged_into_id && hops < 10; hops++) {
    entity = await conn.selectFrom("entities").selectAll().where("id", "=", entity.merged_into_id).executeTakeFirst();
  }
  return entity ?? null;
}

/** Every entity of a kind that mentions can attach to. */
export async function liveEntities(kind: EntityKind | string, conn: Db = db()): Promise<EntityRow[]> {
  return conn.selectFrom("entities").selectAll().where("kind", "=", kind).where("merged_into_id", "is", null).orderBy("id").execute();
}

export interface NewEntity {
  kind: EntityKind | string;
  name: string;
  aliases?: string[];
  relation?: string | null;
}

export async function createEntity(entity: NewEntity, conn: Db = db()): Promise<EntityRow> {
  const name = squish(entity.name);
  return conn
    .insertInto("entities")
    .values({ kind: entity.kind, name, aliases: json(distinctAliases(name, entity.aliases ?? [])), relation: entity.relation ? squish(entity.relation).toLowerCase() : null })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** Aliases without repeats, and without the name itself. */
export function distinctAliases(name: string, aliases: string[]): string[] {
  const seen = new Set([nameKey(name)]);
  const kept: string[] = [];
  for (const alias of aliases) {
    const cleaned = squish(alias);
    const key = nameKey(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    kept.push(cleaned);
  }
  return kept;
}

/**
 * What the machine has learned about an entity: another alias, who they are to
 * you, a real name in place of a stand-in. An entity you edited yourself is
 * left exactly as you set it.
 */
export async function learnAbout(entity: EntityRow, learned: { aliases?: string[]; relation?: string | null; name?: string | null }, conn: Db = db()): Promise<EntityRow> {
  if (entity.user_edited_at) return entity;

  const name = learned.name ? squish(learned.name) : entity.name;
  // The old name stays findable as an alias.
  const aliases = distinctAliases(name, [...entity.aliases, ...(name !== entity.name ? [entity.name] : []), ...(learned.aliases ?? [])]);
  const relation = entity.relation ?? (learned.relation ? squish(learned.relation).toLowerCase() : null);
  if (name === entity.name && relation === entity.relation && aliases.length === entity.aliases.length) return entity;

  return conn
    .updateTable("entities")
    .set({ name, aliases: json(aliases), relation, updated_at: new Date() })
    .where("id", "=", entity.id)
    .returningAll()
    .executeTakeFirstOrThrow();
}

/**
 * Makes one entity out of two. Every mention of `from` moves to `into`, its
 * names become aliases there, and `from` stays on record pointing at the
 * survivor. Returns the survivor with its counts and links recomputed.
 */
export async function mergeEntity(fromId: number, intoId: number, conn: Db = db()): Promise<EntityRow> {
  const from = await conn.selectFrom("entities").selectAll().where("id", "=", fromId).executeTakeFirstOrThrow();
  const into = await liveEntity(intoId, conn);
  if (!into) throw new Error("There is nothing to merge into");
  if (from.id === into.id) return into;

  await conn.updateTable("mentions").set({ entity_id: into.id }).where("entity_id", "=", from.id).execute();
  // Anything that pointed at the merged entity (other merged entities, questions about it) follows it.
  await conn.updateTable("entities").set({ merged_into_id: into.id }).where("merged_into_id", "=", from.id).execute();
  await conn.updateTable("entities").set({ merged_into_id: into.id, updated_at: new Date() }).where("id", "=", from.id).execute();

  // An entity you edited keeps its name and relation; it still gains the other's names as aliases,
  // because that is what merging means.
  const aliases = distinctAliases(into.name, [...into.aliases, from.name, ...from.aliases]);
  await conn
    .updateTable("entities")
    .set({ aliases: json(aliases), relation: into.relation ?? from.relation, updated_at: new Date() })
    .where("id", "=", into.id)
    .execute();

  await recomputeEntities([from.id, into.id], conn);
  await recomputeLinks([from.id, into.id], conn);
  return conn.selectFrom("entities").selectAll().where("id", "=", into.id).executeTakeFirstOrThrow();
}

// --- counts and links ----------------------------------------------------------------

/** A mention counts while it, its moment and its entry are all live. */
const COUNTED = sql`m.active AND mo.active AND e.archived_at IS NULL`;

/** Recomputes first seen, last seen and the counts for these entities from the mentions that count. */
export async function recomputeEntities(ids: number[], conn: Db = db()): Promise<void> {
  for (const id of new Set(ids)) {
    const { rows } = await sql<{ mentions: string; entries: string; first: string | null; last: string | null }>`
      SELECT count(*) AS mentions, count(DISTINCT m.entry_id) AS entries, min(e.occurred_on) AS first, max(e.occurred_on) AS last
      FROM mentions m
      JOIN moments mo ON mo.id = m.moment_id
      JOIN entries e ON e.id = m.entry_id
      WHERE m.entity_id = ${id} AND ${COUNTED}
    `.execute(conn);
    const row = rows[0]!;
    await conn
      .updateTable("entities")
      .set({ mention_count: Number(row.mentions), entry_count: Number(row.entries), first_seen_on: row.first, last_seen_on: row.last, updated_at: new Date() })
      .where("id", "=", id)
      .execute();
  }
}

/**
 * Recomputes every link that touches these entities.
 *
 * Two entities are linked when a moment mentions both. The strength of a link
 * is the share of the moments mentioning either that mention both (0 to 1):
 *
 *   strength = moments with both / (moments with A + moments with B - moments with both)
 *
 * A link whose entities no longer appear together keeps its row at strength 0.
 */
export async function recomputeLinks(ids: number[], conn: Db = db()): Promise<void> {
  const momentCount = async (id: number): Promise<number> => {
    const { rows } = await sql<{ moments: string }>`
      SELECT count(DISTINCT m.moment_id) AS moments
      FROM mentions m JOIN moments mo ON mo.id = m.moment_id JOIN entries e ON e.id = m.entry_id
      WHERE m.entity_id = ${id} AND ${COUNTED}
    `.execute(conn);
    return Number(rows[0]!.moments);
  };

  for (const id of new Set(ids)) {
    const { rows } = await sql<{ other: number; together: string; last: string | null }>`
      SELECT m2.entity_id AS other, count(DISTINCT m.moment_id) AS together, max(e.occurred_on) AS last
      FROM mentions m
      JOIN mentions m2 ON m2.moment_id = m.moment_id AND m2.entity_id <> m.entity_id AND m2.active
      JOIN moments mo ON mo.id = m.moment_id
      JOIN entries e ON e.id = m.entry_id
      WHERE m.entity_id = ${id} AND ${COUNTED}
      GROUP BY m2.entity_id
    `.execute(conn);

    const own = await momentCount(id);
    const seen = new Set<number>();
    for (const row of rows) {
      const other = Number(row.other);
      seen.add(other);
      const together = Number(row.together);
      const either = own + (await momentCount(other)) - together;
      const strength = either > 0 ? Math.round((together / either) * 1000) / 1000 : 0;
      const [a, b] = id < other ? [id, other] : [other, id];
      await conn
        .insertInto("links")
        .values({ a_type: "entity", a_id: a, b_type: "entity", b_id: b, strength, together_count: together, last_seen_on: row.last })
        .onConflict((conflict) =>
          conflict.columns(["a_type", "a_id", "b_type", "b_id"]).doUpdateSet({ strength, together_count: together, last_seen_on: row.last, updated_at: new Date() }),
        )
        .execute();
    }

    // Links this entity had that no moment supports any more.
    const existing = await conn
      .selectFrom("links")
      .select(["id", "a_id", "b_id"])
      .where("a_type", "=", "entity")
      .where("b_type", "=", "entity")
      .where((eb) => eb.or([eb("a_id", "=", id), eb("b_id", "=", id)]))
      .where("together_count", ">", 0)
      .execute();
    for (const link of existing) {
      const other = link.a_id === id ? link.b_id : link.a_id;
      if (!seen.has(other)) await conn.updateTable("links").set({ strength: 0, together_count: 0, updated_at: new Date() }).where("id", "=", link.id).execute();
    }
  }
}

/** The entities an entry's mentions point at, superseded mentions included. */
export async function entityIdsOfEntry(entryId: number, conn: Db = db()): Promise<number[]> {
  const rows = await conn.selectFrom("mentions").select("entity_id").distinct().where("entry_id", "=", entryId).execute();
  return rows.map((row) => row.entity_id);
}

/** Call when an entry is archived or brought back: its mentions stop or start counting. */
export async function refreshEntitiesForEntry(entryId: number, conn: Db = db()): Promise<void> {
  const ids = await entityIdsOfEntry(entryId, conn);
  await recomputeEntities(ids, conn);
  await recomputeLinks(ids, conn);
}

// --- superseding ----------------------------------------------------------------------

export interface Superseded {
  mentions: number;
  items: number;
  suggestions_withdrawn: number;
  /** Entities whose counts and links need recomputing. */
  entity_ids: number[];
}

/** Withdraws the pending suggestions that grew from these extracted items. What you already decided stays. */
export async function withdrawSuggestions(scope: { itemIds?: number[]; momentIds?: number[] }, conn: Db = db()): Promise<number> {
  let withdrawn = 0;
  const now = new Date();
  if (scope.itemIds?.length) {
    const rows = await conn
      .updateTable("suggestions")
      .set({ status: "withdrawn", decided_at: now, updated_at: now })
      .where("status", "=", "pending")
      .where("extracted_item_id", "in", scope.itemIds)
      .returning("id")
      .execute();
    withdrawn += rows.length;
  }
  if (scope.momentIds?.length) {
    const rows = await conn
      .updateTable("suggestions")
      .set({ status: "withdrawn", decided_at: now, updated_at: now })
      .where("status", "=", "pending")
      .where("moment_id", "in", scope.momentIds)
      .returning("id")
      .execute();
    withdrawn += rows.length;
  }
  return withdrawn;
}

/** Supersedes the active mentions and/or items of these moments, and withdraws what was pending from them. */
export async function supersedeMoments(momentIds: number[], what: { mentions?: boolean; items?: boolean }, conn: Db = db()): Promise<Superseded> {
  const result: Superseded = { mentions: 0, items: 0, suggestions_withdrawn: 0, entity_ids: [] };
  if (momentIds.length === 0) return result;
  const now = new Date();

  if (what.mentions) {
    const rows = await conn
      .updateTable("mentions")
      .set({ active: false, superseded_at: now })
      .where("moment_id", "in", momentIds)
      .where("active", "=", true)
      .returning(["id", "entity_id"])
      .execute();
    result.mentions = rows.length;
    result.entity_ids = [...new Set(rows.map((row) => row.entity_id))];
  }
  if (what.items) {
    const rows = await conn
      .updateTable("extracted_items")
      .set({ active: false, superseded_at: now })
      .where("moment_id", "in", momentIds)
      .where("active", "=", true)
      .returning("id")
      .execute();
    result.items = rows.length;
    result.suggestions_withdrawn = await withdrawSuggestions({ itemIds: rows.map((row) => row.id) }, conn);
  }
  return result;
}

/**
 * When an entry's moments are replaced (a correction, a forced re-segmentation),
 * everything read out of the old moments steps aside with them: their mentions
 * and items are superseded, pending suggestions from them are withdrawn, and
 * the entities they touched are recounted.
 */
export async function supersedeStale(entryId: number, conn: Db = db()): Promise<Superseded> {
  const stale = await conn.selectFrom("moments").select("id").where("entry_id", "=", entryId).where("active", "=", false).execute();
  const momentIds = stale.map((moment) => moment.id);
  const result = await supersedeMoments(momentIds, { mentions: true, items: true }, conn);
  // Questions about a mention point at the moment itself, not at an item.
  result.suggestions_withdrawn += await withdrawSuggestions({ momentIds }, conn);
  if (result.entity_ids.length > 0) {
    await recomputeEntities(result.entity_ids, conn);
    await recomputeLinks(result.entity_ids, conn);
  }
  return result;
}
