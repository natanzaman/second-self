import type { Letter, LetterList } from "@second-self/shared";
import { sql } from "kysely";
import { db, type Db } from "../db";
import type { LetterRow } from "../db/schema";
import { HttpError, invalid, notFound } from "../errors";
import { today } from "./entries";

// Letters to a later self. A letter's text stays in the database until the
// letter has been opened: every read here goes through `letterColumns`, which
// asks for it only then, so there is nothing to leak on the way out.

const YEARS_AHEAD = 50;

type ReadLetter = Omit<LetterRow, "body" | "client_uid" | "created_at"> & { body: string | null };

const letterColumns = sql`id, sealed_on, open_on, opened_at, CASE WHEN opened_at IS NOT NULL THEN body END AS body`;

function present(row: ReadLetter): Letter {
  return { id: row.id, sealed_on: row.sealed_on, open_on: row.open_on, opened_at: row.opened_at?.toISOString() ?? null, body: row.body };
}

export async function letterList(conn: Db = db()): Promise<LetterList> {
  const now = await today(conn);
  const { rows } = await sql<ReadLetter>`SELECT ${letterColumns} FROM letters ORDER BY open_on, id`.execute(conn);
  const closed = rows.filter((row) => !row.opened_at);
  const opened = rows.filter((row) => row.opened_at).sort((a, b) => b.opened_at!.getTime() - a.opened_at!.getTime() || b.id - a.id);
  return {
    today: now,
    ready: closed.filter((row) => row.open_on <= now).map(present),
    sealed: closed.filter((row) => row.open_on > now).map(present),
    opened: opened.map(present),
  };
}

async function savedAs(clientUid: string, conn: Db): Promise<Letter | null> {
  const { rows } = await sql<ReadLetter>`SELECT ${letterColumns} FROM letters WHERE client_uid = ${clientUid}`.execute(conn);
  return rows[0] ? present(rows[0]) : null;
}

/** Safe to repeat: the same client_uid returns the letter already saved, even once its day has come. */
export async function sealLetter(params: { body: string; open_on: string; client_uid?: string }, conn: Db = db()): Promise<{ letter: Letter; created: boolean }> {
  const uid = params.client_uid ?? null;
  const existing = uid && (await savedAs(uid, conn));
  if (existing) return { letter: existing, created: false };

  const now = await today(conn);
  if (params.open_on <= now) throw invalid("Choose a day after today to open it.");
  // Days written alike compare as text, 29 February included.
  if (params.open_on > `${Number(now.slice(0, 4)) + YEARS_AHEAD}${now.slice(4)}`) throw invalid(`Choose a day within ${YEARS_AHEAD} years.`);

  const { rows } = await sql<ReadLetter>`
    INSERT INTO letters (body, client_uid, sealed_on, open_on) VALUES (${params.body}, ${uid}, ${now}, ${params.open_on})
    ON CONFLICT (client_uid) DO NOTHING
    RETURNING ${letterColumns}`.execute(conn);
  if (rows[0]) return { letter: present(rows[0]), created: true };
  // Two copies of the same save raced; the other one won.
  return { letter: (await savedAs(uid!, conn))!, created: false };
}

/** The first opening is the one that is kept; a race opens it once. */
export async function openLetter(id: number, conn: Db = db()): Promise<Letter> {
  const now = await today(conn);
  const first = await sql<ReadLetter>`
    UPDATE letters SET opened_at = ${new Date()} WHERE id = ${id} AND opened_at IS NULL AND open_on <= ${now}::date
    RETURNING ${letterColumns}`.execute(conn);
  if (first.rows[0]) return present(first.rows[0]);

  const { rows } = await sql<ReadLetter>`SELECT ${letterColumns} FROM letters WHERE id = ${id}`.execute(conn);
  if (!rows[0]) throw notFound();
  if (!rows[0].opened_at) throw new HttpError(409, "sealed", "This letter is sealed until its day.");
  return present(rows[0]);
}
