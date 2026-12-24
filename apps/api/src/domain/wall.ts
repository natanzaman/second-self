import type { EntryKind, Wall, WallItem } from "@second-self/shared";
import { sql } from "kysely";
import { db, type Db } from "../db";
import { invalid } from "../errors";
import { isDate } from "./time";

// The wall: every photographed page and film, whichever kind of entry it
// belongs to. An input whose file never landed has nothing to show, so it is
// left out.

const WALL_PAGE = 40;

interface Row {
  input_id: number;
  kind: WallItem["kind"];
  photo: boolean;
  duration_ms: number | null;
  position: number;
  entry_id: number;
  entry_kind: EntryKind;
  occurred_on: string;
  preview: string | null;
}

/** Where a page of the wall ends: the day, the entry, and the input's place in it. */
function readCursor(cursor: string): [string, string, string, string] {
  const parts = cursor.split("_");
  const [date, ...numbers] = parts;
  if (parts.length !== 4 || !isDate(date) || !numbers.every((part) => /^\d{1,15}$/.test(part))) throw invalid("That cursor is not valid.");
  return parts as [string, string, string, string];
}

/** The newest day first; within an entry, its pages in the order they were taken. */
export async function wall(query: { kind: WallItem["kind"] | null; cursor: string | null }, conn: Db = db()): Promise<Wall> {
  const after = query.cursor === null ? null : readCursor(query.cursor);
  const found = await sql<Row>`
    SELECT assets.id AS input_id, assets.kind, assets.kind = 'image' AND assets.role = 'original' AND entries.ai_mode <> 'full' AS photo, assets.duration_ms, assets.position, entries.id AS entry_id, entries.kind AS entry_kind, entries.occurred_on, entries.preview
    FROM assets JOIN entries ON entries.id = assets.entry_id
    WHERE entries.archived_at IS NULL
      AND ${query.kind ? sql`assets.kind = ${query.kind}` : sql`assets.kind IN ('image', 'video')`}
      AND EXISTS (SELECT 1 FROM files WHERE files.asset_id = assets.id AND files.role = 'original')
      ${after ? sql`AND (entries.occurred_on, entries.id, -assets.position::bigint, -assets.id) < (${after[0]}::date, ${after[1]}::bigint, -${after[2]}::bigint, -${after[3]}::bigint)` : sql``}
    ORDER BY entries.occurred_on DESC, entries.id DESC, assets.position, assets.id
    LIMIT ${WALL_PAGE + 1}`.execute(conn);

  const rows = found.rows.slice(0, WALL_PAGE);
  const last = rows.at(-1);
  return {
    items: rows.map((row) => ({
      input_id: row.input_id,
      kind: row.kind,
      ...(row.photo ? { photo: true } : {}),
      duration_ms: row.duration_ms,
      entry: { id: row.entry_id, kind: row.entry_kind, occurred_on: row.occurred_on, preview: row.preview },
    })),
    next_cursor: found.rows.length > WALL_PAGE && last ? [last.occurred_on, last.entry_id, last.position, last.input_id].join("_") : null,
  };
}
