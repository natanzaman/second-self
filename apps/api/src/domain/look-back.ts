import { MAX_ECHOES, RANDOM_DAY_MIN_AGE_DAYS, type Echo, type EntryKind, type LookBackDay, type LookBackMemory, type LookBackSpan, type LookBackYear, type OnThisDay, type RandomDay } from "@second-self/shared";
import { sql } from "kysely";
import { AiError, ai } from "../ai";
import { db, type Db } from "../db";
import type { EntryRow } from "../db/schema";
import { today } from "./entries";
import { entrySummaries } from "./present";

// Meeting old entries again: the year at a glance, this day before, a day at
// random, and passages of other days close to this entry's. All of it is read
// from what is stored, and archived entries appear in none of it.

/** An echo is held to more than search is: the same factor matching names uses. */
const ECHO_DISTANCE_FACTOR = 0.8;
/** Shorter passages ("Good night.") resemble each other without saying anything alike. */
const ECHO_MIN_CHARS = 40;
/** A very long entry is heard through its longest passages, so the work stays bounded. */
const ECHO_MAX_MOMENTS = 20;

/** The days of a year that hold an entry; the owner's current year when none is named. */
export async function lookBackYear(asked: number | null, conn: Db = db()): Promise<LookBackYear> {
  const now = await today(conn);
  const year = asked ?? Number(now.slice(0, 4));

  const years = await sql<{ year: number }>`
    SELECT DISTINCT extract(year FROM occurred_on)::int AS year FROM entries WHERE archived_at IS NULL ORDER BY year DESC`.execute(conn);
  // Words are summed inside each entry first, so one with several inputs is still one entry.
  const days = await sql<LookBackDay>`
    SELECT entries.occurred_on AS date, count(*)::int AS entries, coalesce(sum(read.words), 0)::int AS words
    FROM entries
    LEFT JOIN LATERAL (
      SELECT sum(regexp_count(transcripts.text, '[^[:space:]]+')) AS words
      FROM transcripts WHERE transcripts.entry_id = entries.id AND transcripts.current
    ) read ON true
    WHERE entries.archived_at IS NULL
      AND entries.occurred_on BETWEEN make_date(${year}::int, 1, 1) AND make_date(${year}::int, 12, 31)
    GROUP BY entries.occurred_on
    ORDER BY entries.occurred_on`.execute(conn);

  return { year, today: now, years: years.rows.map((row) => row.year), days: days.rows };
}

/** What this day held a week, some months and every number of years ago, the furthest back first. */
export async function onThisDay(conn: Db = db()): Promise<OnThisDay> {
  const now = await today(conn);
  const found = await sql<EntryRow & { span_unit: LookBackSpan["unit"]; span_count: number }>`
    WITH spans AS (
      SELECT unit, count, (${now}::date - step)::date AS date
      FROM (VALUES ('week', 1, interval '1 week'), ('month', 1, interval '1 month'), ('month', 3, interval '3 months'), ('month', 6, interval '6 months')) AS near (unit, count, step)
      UNION ALL
      SELECT 'year', back, (${now}::date - make_interval(years => back))::date
      FROM generate_series(1, (
        SELECT extract(year FROM ${now}::date)::int - extract(year FROM min(occurred_on))::int FROM entries WHERE archived_at IS NULL
      )) AS back
    ), days AS (
      SELECT unit, count, date FROM spans
      UNION ALL
      -- 28 February of a year without a 29th also remembers the 29th of the years that had one.
      SELECT unit, count, date + 1 FROM spans
      WHERE unit = 'year' AND to_char(${now}::date + 1, 'MM-DD') = '03-01' AND to_char(date + 1, 'MM-DD') = '02-29'
    ), once AS (
      SELECT DISTINCT ON (date) unit, count, date FROM days ORDER BY date, unit DESC, count DESC
    )
    SELECT entries.*, once.unit AS span_unit, once.count AS span_count
    FROM once JOIN entries ON entries.occurred_on = once.date
    WHERE entries.archived_at IS NULL
    ORDER BY entries.occurred_on, entries.id DESC`.execute(conn);

  const entries = await entrySummaries(found.rows, conn);
  const memories: LookBackMemory[] = [];
  for (const [index, row] of found.rows.entries()) {
    let memory = memories.at(-1);
    if (memory?.date !== row.occurred_on) {
      memory = { span: { unit: row.span_unit, count: row.span_count }, date: row.occurred_on, entries: [] };
      memories.push(memory);
    }
    memory!.entries.push(entries[index]!);
  }
  return { today: now, memories };
}

/** One day old enough to have been forgotten; `not` is picked again only when it is the only one. */
export async function randomDay(not: string | null, conn: Db = db()): Promise<RandomDay> {
  const now = await today(conn);
  // Grouped by day before picking, so a day with many entries is no likelier than one with a line.
  const found = await sql<EntryRow>`
    WITH picked AS MATERIALIZED (
      SELECT occurred_on FROM entries
      WHERE archived_at IS NULL AND occurred_on <= ${now}::date - ${RANDOM_DAY_MIN_AGE_DAYS}::int
      GROUP BY occurred_on
      ORDER BY (occurred_on IS NOT DISTINCT FROM ${not}::date), random()
      LIMIT 1
    )
    SELECT entries.* FROM entries JOIN picked USING (occurred_on)
    WHERE entries.archived_at IS NULL
    ORDER BY entries.id DESC`.execute(conn);
  const date = found.rows[0]?.occurred_on;
  return { day: date ? { date, entries: await entrySummaries(found.rows, conn) } : null };
}

/** How far apart two passages may be, for the configured embedding model; null when there is none to use. */
function echoLimit(): { model: string; distance: number } | null {
  const model = ai.configuration().embedding?.model;
  if (!model) return null;
  try {
    return { model, distance: ai.for("embedding").maxDistance * ECHO_DISTANCE_FACTOR };
  } catch (error) {
    // Named in the settings but not usable, for want of a key: as in search, that is no matches.
    if (error instanceof AiError) return null;
    throw error;
  }
}

/** Passages of other days that say something close to one of this entry's, from the stored embeddings alone. */
export async function echoesOf(entryId: number, conn: Db = db()): Promise<Echo[]> {
  const limit = echoLimit();
  if (!limit) return [];

  // Both sides are narrowed to the one model before anything is compared:
  // vectors of different sizes cannot be. A zero vector's distance is NaN,
  // which Postgres sorts above every number, so it is never within the limit.
  //
  // A stored vector is long enough to be kept out of line, and is fetched and
  // unpacked again each time it is compared. Passing it through real[] makes a
  // plain copy, once per moment: OFFSET 0 and the LATERALs keep the planner
  // from moving that inside the loop over this entry's moments.
  const found = await sql<{ moment_id: number; id: number; text: string; label: string | null; entry_id: number; kind: EntryKind; occurred_on: string }>`
    WITH mine AS MATERIALIZED (
      SELECT id, (embedding::real[])::vector AS v FROM moments
      WHERE entry_id = ${entryId} AND active AND embedding IS NOT NULL AND embedding_model = ${limit.model} AND char_length(text) >= ${ECHO_MIN_CHARS}
      ORDER BY char_length(text) DESC, id
      LIMIT ${ECHO_MAX_MOMENTS}
    ), theirs AS MATERIALIZED (
      SELECT moments.id, moments.entry_id, moments.embedding FROM moments JOIN entries ON entries.id = moments.entry_id
      WHERE entries.occurred_on <> (SELECT occurred_on FROM entries WHERE id = ${entryId}) AND entries.archived_at IS NULL
        AND moments.active AND moments.embedding IS NOT NULL AND moments.embedding_model = ${limit.model} AND char_length(moments.text) >= ${ECHO_MIN_CHARS}
    ), pairs AS (
      SELECT nearest.moment_id, theirs.id, theirs.entry_id, nearest.distance
      FROM theirs
      CROSS JOIN LATERAL (SELECT (theirs.embedding::real[])::vector AS v OFFSET 0) unpacked
      CROSS JOIN LATERAL (SELECT mine.id AS moment_id, mine.v <=> unpacked.v AS distance FROM mine ORDER BY distance, mine.id LIMIT 1) nearest
    ), closest AS (
      SELECT DISTINCT ON (entry_id) moment_id, id, entry_id, distance FROM pairs
      WHERE distance <= ${limit.distance}::float8
      ORDER BY entry_id, distance, id, moment_id
    )
    SELECT closest.moment_id, moments.id, moments.text, moments.label, entries.id AS entry_id, entries.kind, entries.occurred_on
    FROM closest JOIN moments ON moments.id = closest.id JOIN entries ON entries.id = closest.entry_id
    ORDER BY closest.distance, entries.occurred_on DESC, entries.id DESC
    LIMIT ${MAX_ECHOES}`.execute(conn);

  return found.rows.map((row) => ({
    moment_id: row.moment_id,
    moment: { id: row.id, text: row.text, label: row.label },
    entry: { id: row.entry_id, kind: row.kind, occurred_on: row.occurred_on },
  }));
}
