import type { Chapter, ChapterDetail, ChapterList, EntityKind } from "@second-self/shared";
import { sql, type RawBuilder } from "kysely";
import { db, type Db } from "../db";
import type { ChapterRow, EntryRow } from "../db/schema";
import { invalid, notFound } from "../errors";
import { today } from "./entries";
import { isDate } from "./time";

// Chapters: stretches of the owner's life with a name. A chapter holds no
// entries of its own. They are whichever unarchived ones fall inside its days,
// up to the owner's today, and every number is counted when it is asked for.

const ENTRY_PAGE = 30;
const MOST_MENTIONED = 12;

/** What a request may say about a chapter, already checked against the contract. */
export interface ChapterFields {
  title: string;
  note?: string | null;
  starts_on: string;
  ends_on?: string | null;
}

type Span = Pick<ChapterRow, "starts_on" | "ends_on">;

/** The entries `e` inside a chapter's days. `least` skips a null, so an open chapter ends today. */
const inside = (chapter: Span, now: string): RawBuilder<boolean> =>
  sql<boolean>`e.archived_at IS NULL AND e.occurred_on BETWEEN ${chapter.starts_on}::date AND least(${chapter.ends_on}::date, ${now}::date)`;

function present(row: ChapterRow, entries: number): Chapter {
  return { id: row.id, title: row.title, note: row.note, starts_on: row.starts_on, ends_on: row.ends_on, archived: row.archived_at !== null, entries };
}

async function findChapter(id: number, conn: Db): Promise<ChapterRow> {
  const row = await conn.selectFrom("chapters").selectAll().where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound();
  return row;
}

async function withCount(row: ChapterRow, conn: Db): Promise<Chapter> {
  const found = await sql<{ entries: number }>`SELECT count(*)::int AS entries FROM entries e WHERE ${inside(row, await today(conn))}`.execute(conn);
  return present(row, found.rows[0]!.entries);
}

function inOrder({ starts_on, ends_on }: { starts_on: string; ends_on?: string | null }): void {
  if (ends_on && ends_on < starts_on) throw invalid("A chapter cannot end before it starts.");
}

const noteText = (note: string | null | undefined): string | null => (note?.trim() ? note : null);

export async function listChapters(archived: boolean, conn: Db = db()): Promise<ChapterList> {
  const now = await today(conn);
  const found = await sql<ChapterRow & { entries: number }>`
    SELECT chapters.*, (
      SELECT count(*)::int FROM entries e
      WHERE e.archived_at IS NULL AND e.occurred_on BETWEEN chapters.starts_on AND least(chapters.ends_on, ${now}::date)
    ) AS entries
    FROM chapters WHERE (chapters.archived_at IS NOT NULL) = ${archived}
    ORDER BY chapters.starts_on DESC, chapters.id DESC`.execute(conn);
  const away = await sql<{ count: number }>`SELECT count(*)::int AS count FROM chapters WHERE archived_at IS NOT NULL`.execute(conn);
  return { today: now, chapters: found.rows.map((row) => present(row, row.entries)), archived_count: away.rows[0]!.count };
}

async function savedAs(clientUid: string, conn: Db): Promise<Chapter | null> {
  const row = await conn.selectFrom("chapters").selectAll().where("client_uid", "=", clientUid).executeTakeFirst();
  return row ? withCount(row, conn) : null;
}

/** Safe to repeat: the same client_uid returns the chapter already saved. */
export async function createChapter(fields: ChapterFields & { client_uid?: string }, conn: Db = db()): Promise<{ chapter: Chapter; created: boolean }> {
  const uid = fields.client_uid ?? null;
  const existing = uid && (await savedAs(uid, conn));
  if (existing) return { chapter: existing, created: false };

  inOrder(fields);
  const row = await conn
    .insertInto("chapters")
    .values({ title: fields.title, note: noteText(fields.note), starts_on: fields.starts_on, ends_on: fields.ends_on ?? null, client_uid: uid })
    .onConflict((conflict) => conflict.column("client_uid").doNothing())
    .returningAll()
    .executeTakeFirst();
  if (row) return { chapter: await withCount(row, conn), created: true };
  // Two copies of the same save raced; the other one won.
  return { chapter: (await savedAs(uid!, conn))!, created: false };
}

/** Changes only what is named. The row is held while its days are checked, so two changes cannot cross them. */
export async function updateChapter(id: number, changes: Partial<ChapterFields>): Promise<Chapter> {
  return db()
    .transaction()
    .execute(async (tx) => {
      const row = await tx.selectFrom("chapters").selectAll().where("id", "=", id).forUpdate().executeTakeFirst();
      if (!row) throw notFound();
      const next = {
        title: changes.title ?? row.title,
        note: changes.note === undefined ? row.note : noteText(changes.note),
        starts_on: changes.starts_on ?? row.starts_on,
        ends_on: changes.ends_on === undefined ? row.ends_on : changes.ends_on,
      };
      inOrder(next);
      const updated = await tx.updateTable("chapters").set({ ...next, updated_at: new Date() }).where("id", "=", row.id).returningAll().executeTakeFirstOrThrow();
      return withCount(updated, tx);
    });
}

/** Nothing is deleted, only archived. */
export async function setChapterArchived(id: number, archived: boolean, conn: Db = db()): Promise<Chapter> {
  const row = await findChapter(id, conn);
  if (archived === (row.archived_at !== null)) return withCount(row, conn);
  const updated = await conn
    .updateTable("chapters")
    .set({ archived_at: archived ? new Date() : null, updated_at: new Date() })
    .where("id", "=", row.id)
    .returningAll()
    .executeTakeFirstOrThrow();
  return withCount(updated, conn);
}

/** The chapter with how much was written in it, and who and what came up in the most of its entries. */
export async function chapterDetail(id: number, conn: Db = db()): Promise<ChapterDetail> {
  const row = await findChapter(id, conn);
  const within = inside(row, await today(conn));

  // Words are summed inside each entry first, so one with several inputs is still one entry.
  const totals = await sql<{ entries: number; days: number; words: number }>`
    SELECT count(*)::int AS entries, count(DISTINCT e.occurred_on)::int AS days, coalesce(sum(read.words), 0)::int AS words
    FROM entries e
    LEFT JOIN LATERAL (
      SELECT sum(regexp_count(transcripts.text, '[^[:space:]]+')) AS words
      FROM transcripts WHERE transcripts.entry_id = e.id AND transcripts.current
    ) read ON true
    WHERE ${within}`.execute(conn);

  // The mentions that count are the ones a person's sheet counts: active, in a moment that still stands.
  const mentioned = await sql<{ id: number; kind: EntityKind; name: string; entries: number }>`
    SELECT en.id, en.kind, en.name, count(DISTINCT m.entry_id)::int AS entries
    FROM mentions m
      JOIN moments mo ON mo.id = m.moment_id AND mo.active
      JOIN entries e ON e.id = m.entry_id
      JOIN entities en ON en.id = m.entity_id AND en.merged_into_id IS NULL AND en.archived_at IS NULL
    WHERE m.active AND ${within}
    GROUP BY en.id
    ORDER BY entries DESC, count(*) DESC, en.id
    LIMIT ${MOST_MENTIONED}`.execute(conn);

  const { entries, days, words } = totals.rows[0]!;
  return { chapter: present(row, entries), days, words, mentioned: mentioned.rows };
}

/** One page of its entries in the order they happened: the timeline's own order, the other way round. */
export async function chapterEntries(id: number, cursor: string | null, conn: Db = db()): Promise<{ entries: EntryRow[]; nextCursor: string | null }> {
  const row = await findChapter(id, conn);
  let after = sql``;
  if (cursor !== null) {
    const [, date, last] = /^([\d-]{10})_(\d{1,15})$/.exec(cursor) ?? [];
    if (!isDate(date)) throw invalid("That cursor is not valid.");
    after = sql`AND (e.occurred_on, e.id) > (${date}::date, ${Number(last)}::bigint)`;
  }
  const found = await sql<EntryRow>`
    SELECT e.* FROM entries e WHERE ${inside(row, await today(conn))} ${after}
    ORDER BY e.occurred_on, e.id LIMIT ${ENTRY_PAGE + 1}`.execute(conn);
  const entries = found.rows.slice(0, ENTRY_PAGE);
  const last = entries.at(-1);
  return { entries, nextCursor: found.rows.length > ENTRY_PAGE && last ? `${last.occurred_on}_${last.id}` : null };
}
