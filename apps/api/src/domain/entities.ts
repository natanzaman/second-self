import type { Entity, EntityKind, EntityRef, EntitySheet, ExtractedItem, ItemKind, Mention, MentionList, UpdateEntityRequest } from "@second-self/shared";
import { sql, type RawBuilder } from "kysely";
import { db, json, type Db } from "../db";
import { ENTITY_FIELDS, type EntityFields, type EntityRow } from "../db/schema";
import { invalid, notFound } from "../errors";
import { inTransaction } from "./actions";
import { recomputeLinks } from "./extraction";
import { isDate } from "./time";

// People, places, projects and interests: the read and edit side.
//
// The pipeline writes entities and their mentions. Here they are listed, shown
// as a sheet, corrected by the owner, and merged. Counts and dates are always
// worked out from live mentions (active, in a moment that still stands, in an
// entry that is not archived), so archiving an entry or re-reading it changes
// what a sheet says without anything having to remember to update a number.

const MENTION_PAGE = 30;

/**
 * Held to a transaction's end by whatever decides who is who: resolve, merges,
 * and the recount when an entry is archived. No model call is made under it.
 */
export const RESOLVE_LOCK = 4242001;

interface Stats {
  mentions: number | string | null;
  entries: number | string | null;
  first_seen: string | null;
  last_seen: string | null;
}

const FIELDS = sql.join(ENTITY_FIELDS.map((field) => sql.ref(`en.${field}`)));

/** Mentions that count, with the day and input each belongs to. */
const LIVE = sql`mentions m JOIN moments mo ON mo.id = m.moment_id AND mo.active JOIN entries e ON e.id = m.entry_id AND e.archived_at IS NULL`;

const stats = (only: RawBuilder<unknown>) => sql`(SELECT m.entity_id, count(*) AS mentions, count(DISTINCT m.entry_id) AS entries, min(e.occurred_on) AS first_seen, max(e.occurred_on) AS last_seen
  FROM ${LIVE} WHERE m.active AND ${only} GROUP BY m.entity_id)`;
const STATS = stats(sql`true`);

export function entityRef(row: Pick<EntityRow, "id" | "kind" | "name">): EntityRef {
  return { id: row.id, kind: row.kind as EntityKind, name: row.name };
}

function present(row: EntityFields & Stats): Entity {
  return {
    ...entityRef(row),
    aliases: row.aliases,
    relation: row.relation,
    summary: row.summary,
    first_seen_on: row.first_seen,
    last_seen_on: row.last_seen,
    mention_count: Number(row.mentions ?? 0),
    entry_count: Number(row.entries ?? 0),
    archived: row.archived_at !== null,
  };
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/** Most recently mentioned first. Merged entities, and ones nothing mentions any more, are left out. */
export async function listEntities(filter: { kind?: string | null; q?: string | null; archived?: boolean }, conn: Db = db()): Promise<Entity[]> {
  const conditions: RawBuilder<unknown>[] = [sql`en.merged_into_id IS NULL`, filter.archived ? sql`en.archived_at IS NOT NULL` : sql`en.archived_at IS NULL`];
  if (filter.kind) conditions.push(sql`en.kind = ${filter.kind}`);
  const query = filter.q?.trim();
  if (query) {
    const like = `%${escapeLike(query)}%`;
    conditions.push(
      sql`(en.name ILIKE ${like} OR en.relation ILIKE ${like} OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(en.aliases) alias WHERE alias ILIKE ${like}))`,
    );
  }

  // Only the listed ones' mentions are counted, not the whole journal's.
  const listed = sql.join(conditions, sql` AND `);
  const result = await sql<EntityFields & Stats>`
    SELECT ${FIELDS}, s.mentions, s.entries, s.first_seen, s.last_seen
    FROM entities en JOIN ${stats(sql`m.entity_id IN (SELECT en.id FROM entities en WHERE ${listed})`)} s ON s.entity_id = en.id
    WHERE ${listed}
    ORDER BY s.last_seen DESC NULLS LAST, s.mentions DESC, en.id DESC
    LIMIT 1000`.execute(conn);
  return result.rows.map(present);
}

export async function findEntityRow(id: number, conn: Db = db()): Promise<EntityFields> {
  if (!Number.isInteger(id)) throw notFound();
  const row = await conn.selectFrom("entities").select(ENTITY_FIELDS).where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound();
  return row;
}

/** The entity an id stands for now: the survivor, if this one was merged away. */
export async function survivor(id: number, conn: Db = db()): Promise<EntityFields> {
  return (await survivors([id], conn)).get(id)!;
}

/** How many merges are followed, so a loop of them ends somewhere. */
const MAX_HOPS = 20;

/** The survivor of each of these ids, in one query however many there are. Not found when any of them, or one it was merged into, is missing. */
export async function survivors(ids: number[], conn: Db = db()): Promise<Map<number, EntityFields>> {
  if (ids.some((id) => !Number.isInteger(id))) throw notFound();
  if (ids.length === 0) return new Map();
  const { rows } = await sql<EntityFields & { start_id: number; hops: number }>`
    WITH RECURSIVE chain AS (
      SELECT id AS start_id, id, merged_into_id, 0 AS hops FROM entities WHERE id IN (${sql.join(ids)})
      UNION ALL
      SELECT chain.start_id, next.id, next.merged_into_id, chain.hops + 1
      FROM chain JOIN entities next ON next.id = chain.merged_into_id WHERE chain.hops < ${MAX_HOPS}
    )
    SELECT DISTINCT ON (chain.start_id) chain.start_id, chain.hops, ${FIELDS}
    FROM chain JOIN entities en ON en.id = chain.id ORDER BY chain.start_id, chain.hops DESC`.execute(conn);

  const found = new Map<number, EntityFields>();
  for (const { start_id, hops, ...row } of rows) {
    if (row.merged_into_id !== null && hops < MAX_HOPS) throw notFound(); // it was merged into one that is not there
    found.set(start_id, row);
  }
  if (ids.some((id) => !found.has(id))) throw notFound();
  return found;
}

export async function presentEntity(id: number, conn: Db = db()): Promise<Entity> {
  const result = await sql<EntityFields & Stats>`
    SELECT ${FIELDS}, s.mentions, s.entries, s.first_seen, s.last_seen
    FROM entities en LEFT JOIN ${STATS} s ON s.entity_id = en.id WHERE en.id = ${id}`.execute(conn);
  const row = result.rows[0];
  if (!row) throw notFound();
  return present(row);
}

interface MentionRecord {
  id: number;
  entity_id: number;
  entity_kind: string;
  entity_name: string;
  surface: string;
  quote: string;
  moment_id: number;
  entry_id: number;
  input_id: number;
  occurred_on: string;
  start_char: number | null;
  end_char: number | null;
}

const MENTION_FIELDS = sql`m.id, m.entity_id, en.kind AS entity_kind, en.name AS entity_name, m.surface, m.quote, m.moment_id, m.entry_id,
  mo.asset_id AS input_id, e.occurred_on, m.start_char, m.end_char`;

function presentMention(row: MentionRecord): Mention {
  return {
    id: row.id,
    entity: { id: row.entity_id, kind: row.entity_kind as EntityKind, name: row.entity_name },
    surface: row.surface,
    quote: row.quote,
    moment_id: row.moment_id,
    entry_id: row.entry_id,
    input_id: row.input_id,
    occurred_on: row.occurred_on,
    start_char: row.start_char,
    end_char: row.end_char,
  };
}

/** One page of an entity's mentions, newest first. */
export async function entityMentions(entityId: number, cursor?: string | null, conn: Db = db()): Promise<MentionList> {
  let after = sql``;
  if (cursor) {
    const [date, id] = cursor.split("_");
    if (!isDate(date) || !Number.isInteger(Number(id))) throw invalid("That page does not exist.");
    after = sql`AND (e.occurred_on, m.id) < (${date}::date, ${Number(id)})`;
  }
  const result = await sql<MentionRecord>`
    SELECT ${MENTION_FIELDS} FROM ${LIVE} JOIN entities en ON en.id = m.entity_id
    WHERE m.active AND m.entity_id = ${entityId} ${after}
    ORDER BY e.occurred_on DESC, m.id DESC LIMIT ${MENTION_PAGE + 1}`.execute(conn);

  const page = result.rows.slice(0, MENTION_PAGE);
  const last = page.at(-1);
  return { mentions: page.map(presentMention), next_cursor: result.rows.length > MENTION_PAGE && last ? `${last.occurred_on}_${last.id}` : null };
}

/** The sheet: who they are to you, what you have said about them, who they come up with, and when. */
export async function entitySheet(id: number, conn: Db = db()): Promise<EntitySheet> {
  const row = await survivor(id, conn);
  const page = await entityMentions(row.id, null, conn);

  const related = await sql<{ id: number; kind: string; name: string; strength: number; together_count: number }>`
    SELECT other.id, other.kind, other.name, l.strength, l.together_count
    FROM links l JOIN entities other ON other.id = CASE WHEN l.a_id = ${row.id} THEN l.b_id ELSE l.a_id END
    WHERE l.a_type = 'entity' AND l.b_type = 'entity' AND (l.a_id = ${row.id} OR l.b_id = ${row.id})
      AND other.merged_into_id IS NULL AND other.archived_at IS NULL AND (l.together_count > 0 OR l.strength > 0)
    ORDER BY l.strength DESC, l.together_count DESC, other.id LIMIT 24`.execute(conn);

  const months = await sql<{ month: string; mentions: string }>`
    SELECT to_char(e.occurred_on, 'YYYY-MM') AS month, count(*) AS mentions
    FROM ${LIVE} WHERE m.active AND m.entity_id = ${row.id} GROUP BY 1 ORDER BY 1`.execute(conn);

  return {
    entity: await presentEntity(row.id, conn),
    mentions: page.mentions,
    next_cursor: page.next_cursor,
    related: related.rows.map((other) => ({ entity: entityRef(other), strength: Number(other.strength), together_count: Number(other.together_count) })),
    months: months.rows.map((month) => ({ month: month.month, mentions: Number(month.mentions) })),
  };
}

function cleanAliases(aliases: string[], name: string): string[] {
  const seen = new Set([name.trim().toLowerCase()]);
  const kept: string[] = [];
  for (const alias of aliases) {
    const trimmed = alias.trim();
    if (!trimmed || seen.has(trimmed.toLowerCase())) continue;
    seen.add(trimmed.toLowerCase());
    kept.push(trimmed);
  }
  return kept;
}

/** Your own name, kind, aliases and relation. From then on they outrank whatever the machine reads. */
export async function updateEntity(id: number, changes: UpdateEntityRequest, conn: Db = db()): Promise<Entity> {
  return inTransaction(conn, (tx) => updateEntityIn(tx, id, changes));
}

async function updateEntityIn(conn: Db, id: number, changes: UpdateEntityRequest): Promise<Entity> {
  // Locked, because every field is written back: an edit or merge made meanwhile is waited for, then kept.
  const found = await findEntityRow(id, conn);
  const row = await conn.selectFrom("entities").selectAll().where("id", "=", found.id).forUpdate().executeTakeFirstOrThrow();
  if (row.merged_into_id !== null) throw invalid("This one was merged into another. Edit that one instead.");

  const name = changes.name?.trim() ?? row.name;
  if (!name) throw invalid("Give it a name.");
  // A replaced name is kept as an alias, so the same words are still recognised.
  const aliases = cleanAliases([...(changes.aliases ?? row.aliases), ...(changes.aliases === undefined && name !== row.name ? [row.name] : [])], name);

  await conn
    .updateTable("entities")
    .set({
      name,
      kind: changes.kind ?? row.kind,
      aliases: json(aliases),
      relation: changes.relation === undefined ? row.relation : changes.relation?.trim() || null,
      archived_at: changes.archived === undefined ? row.archived_at : changes.archived ? (row.archived_at ?? new Date()) : null,
      user_edited_at: new Date(),
      updated_at: new Date(),
    })
    .where("id", "=", row.id)
    .execute();
  return presentEntity(row.id, conn);
}

/** Brings the stored counts and dates in line with the live mentions. */
export async function recountEntity(id: number, conn: Db = db()): Promise<void> {
  await sql`
    UPDATE entities en SET mention_count = coalesce(s.mentions, 0), entry_count = coalesce(s.entries, 0),
      first_seen_on = s.first_seen, last_seen_on = s.last_seen, updated_at = now()
    FROM (SELECT ${id}::bigint AS entity_id) target LEFT JOIN ${STATS} s ON s.entity_id = target.entity_id
    WHERE en.id = target.entity_id`.execute(conn);
}

/**
 * Two entities turn out to be one. Every mention and alias of `fromId` moves to
 * `intoId`, links are repointed and their counts worked out again, and `fromId`
 * stays behind pointing at the survivor. Nothing is deleted except a link that
 * would join the survivor to itself.
 */
export async function mergeEntities(fromId: number, intoId: number, conn: Db = db()): Promise<EntityFields> {
  return inTransaction(conn, async (tx) => {
    // One merge at a time, and not while resolve is deciding who a mention is. Checked
    // only once both rows are held, so of two opposite merges the second sees the first.
    await sql`SELECT pg_advisory_xact_lock(${RESOLVE_LOCK})`.execute(tx);
    if (Number.isInteger(fromId)) await tx.selectFrom("entities").select("id").where("id", "in", [fromId, intoId]).orderBy("id").forUpdate().execute();
    const from = await findEntityRow(fromId, tx);
    const into = await tx.selectFrom("entities").select(ENTITY_FIELDS).where("id", "=", intoId).executeTakeFirst();
    if (!into) throw invalid("The one to merge into does not exist.");
    if (from.id === into.id) throw invalid("An entity cannot be merged into itself.");
    if (into.merged_into_id !== null) throw invalid("That one has itself been merged. Merge into the one it became.");
    if (from.merged_into_id === into.id) return into; // already done
    if (from.merged_into_id !== null) throw invalid("This one has already been merged into another.");

    await tx.updateTable("mentions").set({ entity_id: into.id }).where("entity_id", "=", from.id).execute();

    await tx
      .updateTable("entities")
      .set({ aliases: json(cleanAliases([...into.aliases, from.name, ...from.aliases], into.name)), relation: into.relation ?? from.relation, updated_at: new Date() })
      .where("id", "=", into.id)
      .execute();
    // Anything merged into `from` earlier now leads straight to the survivor.
    await tx.updateTable("entities").set({ merged_into_id: into.id }).where("merged_into_id", "=", from.id).execute();
    await tx.updateTable("entities").set({ merged_into_id: into.id, updated_at: new Date() }).where("id", "=", from.id).execute();

    // Links: each one that touched `from` now touches the survivor instead.
    const links = await tx
      .selectFrom("links")
      .selectAll()
      .where((eb) => eb.or([eb.and([eb("a_type", "=", "entity"), eb("a_id", "=", from.id)]), eb.and([eb("b_type", "=", "entity"), eb("b_id", "=", from.id)])]))
      .execute();
    for (const link of links) {
      await tx.deleteFrom("links").where("id", "=", link.id).execute();
      const other = link.a_type === "entity" && link.a_id === from.id ? { type: link.b_type, id: link.b_id } : { type: link.a_type, id: link.a_id };
      if (other.type === "entity" && other.id === into.id) continue; // would join the survivor to itself

      const [a, b] = orderEnds({ type: "entity", id: into.id }, other);
      await sql`
        INSERT INTO links (a_type, a_id, b_type, b_id, strength, together_count, last_seen_on)
        VALUES (${a.type}, ${a.id}, ${b.type}, ${b.id}, ${link.strength}, ${link.together_count}, ${link.last_seen_on})
        ON CONFLICT (a_type, a_id, b_type, b_id) DO UPDATE SET
          strength = greatest(links.strength, excluded.strength),
          together_count = links.together_count + excluded.together_count,
          last_seen_on = greatest(links.last_seen_on, excluded.last_seen_on),
          updated_at = now()`.execute(tx);
    }
    // How often two entities appear in the same moment is a fact about the mentions; count it again.
    await sql`
      UPDATE links l SET updated_at = now(), together_count = (
        SELECT count(DISTINCT ma.moment_id)
        FROM mentions ma
          JOIN mentions mb ON mb.moment_id = ma.moment_id AND mb.active
          JOIN moments mo ON mo.id = ma.moment_id AND mo.active
          JOIN entries e ON e.id = ma.entry_id AND e.archived_at IS NULL
        WHERE ma.active AND ma.entity_id = l.a_id AND mb.entity_id = l.b_id)
      WHERE l.a_type = 'entity' AND l.b_type = 'entity' AND (l.a_id = ${into.id} OR l.b_id = ${into.id})`.execute(tx);
    // ...and so is how strong each link is: the connect pass's own formula, from the mentions as they now stand.
    await recomputeLinks([into.id], tx);

    // A question about whether `from` is someone already known has just been answered.
    await tx
      .updateTable("suggestions")
      .set({ status: "withdrawn", decided_at: new Date(), updated_at: new Date() })
      .where("kind", "=", "question")
      .where("status", "=", "pending")
      .where("entity_id", "=", from.id)
      .execute();

    await recountEntity(into.id, tx);
    await recountEntity(from.id, tx);
    return findEntityRow(into.id, tx);
  });
}

/** A link is stored once per pair, lower end first (by type, then id). */
function orderEnds(one: { type: string; id: number }, two: { type: string; id: number }): [{ type: string; id: number }, { type: string; id: number }] {
  const first = one.type < two.type || (one.type === two.type && one.id <= two.id);
  return first ? [one, two] : [two, one];
}

// --- what a single entry shows inside its moments --------------------------------

export async function mentionsForMoments(momentIds: number[], conn: Db = db()): Promise<Map<number, Mention[]>> {
  const grouped = new Map<number, Mention[]>();
  if (momentIds.length === 0) return grouped;
  const result = await sql<MentionRecord>`
    SELECT ${MENTION_FIELDS} FROM ${LIVE} JOIN entities en ON en.id = m.entity_id
    WHERE m.active AND m.moment_id IN (${sql.join(momentIds)})
    ORDER BY m.moment_id, m.start_char NULLS LAST, m.id`.execute(conn);
  for (const row of result.rows) grouped.set(row.moment_id, [...(grouped.get(row.moment_id) ?? []), presentMention(row)]);
  return grouped;
}

interface ItemRecord {
  id: number;
  kind: string;
  text: string;
  quote: string;
  moment_id: number;
  entry_id: number;
  occurred_on: string;
}

export function presentItem(row: ItemRecord): ExtractedItem {
  return { id: row.id, kind: row.kind as ItemKind, text: row.text, quote: row.quote, moment_id: row.moment_id, entry_id: row.entry_id, occurred_on: row.occurred_on };
}

const ITEMS = sql`extracted_items i JOIN moments mo ON mo.id = i.moment_id AND mo.active JOIN entries e ON e.id = i.entry_id AND e.archived_at IS NULL`;
const ITEM_FIELDS = sql`i.id, i.kind, i.text, i.quote, i.moment_id, i.entry_id, e.occurred_on`;

export async function itemsForMoments(momentIds: number[], conn: Db = db()): Promise<Map<number, ExtractedItem[]>> {
  const grouped = new Map<number, ExtractedItem[]>();
  if (momentIds.length === 0) return grouped;
  const result = await sql<ItemRecord>`
    SELECT ${ITEM_FIELDS} FROM ${ITEMS} WHERE i.active AND i.moment_id IN (${sql.join(momentIds)}) ORDER BY i.moment_id, i.id`.execute(conn);
  for (const row of result.rows) grouped.set(row.moment_id, [...(grouped.get(row.moment_id) ?? []), presentItem(row)]);
  return grouped;
}

/** What a day's entries say got done. */
export async function accomplishmentsOn(date: string, conn: Db = db()): Promise<ExtractedItem[]> {
  const result = await sql<ItemRecord>`
    SELECT ${ITEM_FIELDS} FROM ${ITEMS} WHERE i.active AND i.kind = 'accomplishment' AND e.occurred_on = ${date}::date ORDER BY i.entry_id, i.id`.execute(conn);
  return result.rows.map(presentItem);
}

/** How many people and interests the journal holds (the same ones the lists show). */
export async function entityCounts(conn: Db = db()): Promise<{ people: number; interests: number }> {
  const result = await sql<{ kind: string; count: string }>`
    SELECT en.kind, count(*) AS count FROM entities en
    WHERE en.merged_into_id IS NULL AND en.archived_at IS NULL
      AND EXISTS (SELECT 1 FROM ${LIVE} WHERE m.active AND m.entity_id = en.id)
    GROUP BY en.kind`.execute(conn);
  const of = (kind: string) => Number(result.rows.find((row) => row.kind === kind)?.count ?? 0);
  return { people: of("person"), interests: of("interest") };
}
