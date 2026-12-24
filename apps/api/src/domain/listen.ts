import type { EntryKind, Listen, ListenPassage } from "@second-self/shared";
import { sql } from "kysely";
import { db, type Db } from "../db";
import type { MomentRow, TranscriptRow } from "../db/schema";
import { invalid } from "../errors";
import { isDate } from "./time";
import { timeRangeFor } from "./transcripts";

// Listen back: the recordings of some days, one after another, with their
// words. An input whose file never landed has nothing to play, so it is left out.

const LISTEN_PAGE = 30;

interface Row {
  input_id: number;
  duration_ms: number | null;
  position: number;
  entry_id: number;
  entry_kind: EntryKind;
  occurred_on: string;
  preview: string | null;
}

type Words = Pick<TranscriptRow, "id" | "asset_id" | "text" | "segments">;
type Part = Pick<MomentRow, "asset_id" | "transcript_id" | "start_char" | "label">;

/** Where a page ends: the day, the entry, and the input's place in it. */
function readCursor(cursor: string): [string, string, string, string] {
  const parts = cursor.split("_");
  const [date, ...numbers] = parts;
  if (parts.length !== 4 || !isDate(date) || !numbers.every((part) => /^\d{1,15}$/.test(part))) throw invalid("That cursor is not valid.");
  return parts as [string, string, string, string];
}

/**
 * The words cut at each blank line, and where one moment gives way to the next.
 * The times are the transcript's own, the ones a moment's start comes from.
 */
function passages(transcript: Words, moments: Part[]): ListenPassage[] {
  const cuts = new Set([0, transcript.text.length]);
  // Moments read from an older version of the words do not fit these.
  for (const moment of moments) if (moment.transcript_id === transcript.id) cuts.add(moment.start_char);
  for (const gap of transcript.text.matchAll(/\r?\n[^\S\n]*\r?\n/g)) cuts.add(gap.index + gap[0].length);
  const places = [...cuts].sort((a, b) => a - b);
  return places.slice(0, -1).flatMap((start, index) => {
    const end = places[index + 1]!;
    const text = transcript.text.slice(start, end).trim();
    return text ? [{ start_ms: timeRangeFor(transcript, start, end)[0], text }] : [];
  });
}

/** The oldest day first; within a day the order of the timeline, and within an entry its own. */
export async function listen(query: { from: string | null; to: string | null; cursor: string | null }, conn: Db = db()): Promise<Listen> {
  const after = query.cursor === null ? null : readCursor(query.cursor);
  const heard = sql`
    FROM assets JOIN entries ON entries.id = assets.entry_id
    WHERE entries.archived_at IS NULL AND assets.kind = 'audio'
      AND EXISTS (SELECT 1 FROM files WHERE files.asset_id = assets.id AND files.role = 'original')
      ${query.from ? sql`AND entries.occurred_on >= ${query.from}::date` : sql``}
      ${query.to ? sql`AND entries.occurred_on <= ${query.to}::date` : sql``}`;

  const found = await sql<Row>`
    SELECT assets.id AS input_id, assets.duration_ms, assets.position, entries.id AS entry_id, entries.kind AS entry_kind, entries.occurred_on, entries.preview
    ${heard}
      ${after ? sql`AND (entries.occurred_on, entries.id, assets.position::bigint, assets.id) > (${after[0]}::date, ${after[1]}::bigint, ${after[2]}::bigint, ${after[3]}::bigint)` : sql``}
    ORDER BY entries.occurred_on, entries.id, assets.position, assets.id
    LIMIT ${LISTEN_PAGE + 1}`.execute(conn);
  const totals = await sql<{ count: number; total_ms: string }>`SELECT count(*)::int AS count, coalesce(sum(assets.duration_ms), 0)::text AS total_ms ${heard}`.execute(conn);

  const rows = found.rows.slice(0, LISTEN_PAGE);
  const last = rows.at(-1);
  const ids = rows.map((row) => row.input_id);
  const transcripts: Words[] = ids.length
    ? await conn.selectFrom("transcripts").select(["id", "asset_id", "text", "segments"]).where("asset_id", "in", ids).where("current", "=", true).execute()
    : [];
  const moments: Part[] = ids.length
    ? await conn.selectFrom("moments").select(["asset_id", "transcript_id", "start_char", "label"]).where("asset_id", "in", ids).where("active", "=", true).orderBy("position").execute()
    : [];

  return {
    items: rows.map((row) => {
      const transcript = transcripts.find((one) => one.asset_id === row.input_id);
      const own = moments.filter((one) => one.asset_id === row.input_id);
      return {
        input_id: row.input_id,
        duration_ms: row.duration_ms,
        entry: { id: row.entry_id, kind: row.entry_kind, occurred_on: row.occurred_on },
        title: own.find((one) => one.label)?.label ?? row.preview,
        passages: transcript ? passages(transcript, own) : [],
      };
    }),
    next_cursor: found.rows.length > LISTEN_PAGE && last ? [last.occurred_on, last.entry_id, last.position, last.input_id].join("_") : null,
    count: totals.rows[0]!.count,
    total_ms: Number(totals.rows[0]!.total_ms),
  };
}
