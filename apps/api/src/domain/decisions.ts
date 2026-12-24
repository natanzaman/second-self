import type { Decision, DecisionList, DecisionVerdict } from "@second-self/shared";
import { sql } from "kysely";
import { db, type Db } from "../db";
import type { DecisionRow } from "../db/schema";
import { HttpError, invalid, notFound } from "../errors";
import { today } from "./entries";
import { ownerTimeZone } from "./extraction";
import { dayIn } from "./when";

// Decisions, kept as they were written so that how they turned out can be held
// against what was expected. They can be changed on the day they were recorded
// and not after; what is added later is the outcome, beside them.

export interface DecisionFields {
  title?: string;
  why?: string | null;
  expected?: string | null;
  confidence?: number | null;
  decided_on?: string;
  review_on?: string | null;
}

const fixed = (message: string) => new HttpError(409, "fixed", message);

/** Text as it was written; nothing but blanks is no text. */
const written = (text: string | null | undefined): string | null => (text?.trim() ? text : null);

/** Recorded on the owner's today, which ends at midnight where the owner is. */
const recordedToday = (row: Pick<DecisionRow, "created_at">, zone: string) => dayIn(zone, row.created_at) === dayIn(zone);

function present(row: DecisionRow, zone: string): Decision {
  return {
    id: row.id,
    title: row.title,
    why: row.why,
    expected: row.expected,
    confidence: row.confidence,
    decided_on: row.decided_on,
    review_on: row.review_on,
    outcome: row.outcome,
    verdict: row.verdict as DecisionVerdict | null,
    reviewed_on: row.reviewed_on,
    archived: row.archived_at !== null,
    editable: recordedToday(row, zone),
  };
}

function checkDays(decidedOn: string, reviewOn: string | null, now: string): void {
  if (decidedOn > now) throw invalid("The day you decided cannot be later than today.");
  if (reviewOn !== null && reviewOn <= decidedOn) throw invalid("Choose a day to look again that comes after the day you decided.");
}

export async function listDecisions(archived: boolean, conn: Db = db()): Promise<DecisionList> {
  const zone = await ownerTimeZone(conn);
  const now = dayIn(zone);
  const { count } = await conn.selectFrom("decisions").select(sql<number>`count(*)::int`.as("count")).where("archived_at", "is not", null).executeTakeFirstOrThrow();
  const list: DecisionList = { today: now, due: [], waiting: [], reviewed: [], archived_count: count };

  if (archived) {
    const rows = await conn.selectFrom("decisions").selectAll().where("archived_at", "is not", null).orderBy("archived_at", "desc").orderBy("id", "desc").execute();
    list.reviewed = rows.map((row) => present(row, zone));
    return list;
  }

  // Ascending puts those with no day to look again last, which is where they belong.
  const open = await conn.selectFrom("decisions").selectAll().where("archived_at", "is", null).where("reviewed_on", "is", null).orderBy("review_on").orderBy("id").execute();
  for (const row of open) (row.review_on !== null && row.review_on <= now ? list.due : list.waiting).push(present(row, zone));
  const reviewed = await conn.selectFrom("decisions").selectAll().where("archived_at", "is", null).where("reviewed_on", "is not", null).orderBy("reviewed_on", "desc").orderBy("id", "desc").execute();
  list.reviewed = reviewed.map((row) => present(row, zone));
  return list;
}

async function savedAs(clientUid: string, zone: string, conn: Db): Promise<Decision | null> {
  const row = await conn.selectFrom("decisions").selectAll().where("client_uid", "=", clientUid).executeTakeFirst();
  return row ? present(row, zone) : null;
}

/** Safe to repeat: the same client_uid returns the decision already saved. */
export async function createDecision(fields: DecisionFields & { title: string; client_uid?: string }, conn: Db = db()): Promise<{ decision: Decision; created: boolean }> {
  const zone = await ownerTimeZone(conn);
  const uid = fields.client_uid ?? null;
  const existing = uid && (await savedAs(uid, zone, conn));
  if (existing) return { decision: existing, created: false };

  const at = new Date();
  const now = dayIn(zone, at);
  const decidedOn = fields.decided_on ?? now;
  const reviewOn = fields.review_on ?? null;
  checkDays(decidedOn, reviewOn, now);
  const row = await conn
    .insertInto("decisions")
    .values({
      title: fields.title,
      client_uid: uid,
      why: written(fields.why),
      expected: written(fields.expected),
      confidence: fields.confidence ?? null,
      decided_on: decidedOn,
      review_on: reviewOn,
      created_at: at,
      updated_at: at,
    })
    .onConflict((conflict) => conflict.column("client_uid").doNothing())
    .returningAll()
    .executeTakeFirst();
  if (row) return { decision: present(row, zone), created: true };
  // Two copies of the same save raced; the other one won.
  return { decision: (await savedAs(uid!, zone, conn))!, created: false };
}

/** The day to look again moves until it has been looked at; everything else only on the day it was recorded. */
export async function updateDecision(id: number, fields: DecisionFields): Promise<Decision> {
  return db()
    .transaction()
    .execute(async (trx) => {
      const zone = await ownerTimeZone(trx);
      // Held, so a review sent at the same moment lands wholly before or after.
      const row = await trx.selectFrom("decisions").selectAll().where("id", "=", id).forUpdate().executeTakeFirst();
      if (!row) throw notFound();

      const { review_on, ...original } = fields;
      if (Object.values(original).some((value) => value !== undefined) && !recordedToday(row, zone)) {
        throw fixed("What you wrote about a decision can only be changed on the day you recorded it.");
      }
      if (review_on !== undefined && review_on !== row.review_on && row.reviewed_on !== null) throw fixed("You have already looked at this one again.");

      const decidedOn = fields.decided_on ?? row.decided_on;
      const reviewOn = review_on === undefined ? row.review_on : review_on;
      if (fields.decided_on !== undefined || review_on !== undefined) checkDays(decidedOn, reviewOn, dayIn(zone));
      const changed = await trx
        .updateTable("decisions")
        .set({
          title: fields.title ?? row.title,
          why: fields.why === undefined ? row.why : written(fields.why),
          expected: fields.expected === undefined ? row.expected : written(fields.expected),
          confidence: fields.confidence === undefined ? row.confidence : fields.confidence,
          decided_on: decidedOn,
          review_on: reviewOn,
          updated_at: new Date(),
        })
        .where("id", "=", id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return present(changed, zone);
    });
}

/** How it turned out. Sent again it puts the outcome right, and keeps the day it was first looked at. */
export async function reviewDecision(id: number, verdict: DecisionVerdict, outcome: string | null | undefined, conn: Db = db()): Promise<Decision> {
  const now = await today(conn);
  const row = await conn
    .updateTable("decisions")
    .set({
      verdict,
      ...(outcome === undefined ? {} : { outcome: written(outcome) }),
      reviewed_on: sql<string>`coalesce(reviewed_on, ${now}::date)`,
      updated_at: new Date(),
    })
    .where("id", "=", id)
    .returningAll()
    .executeTakeFirst();
  if (!row) throw notFound();
  return present(row, await ownerTimeZone(conn));
}

/** Out of the list, or back into it. Doing it twice changes nothing. */
export async function setDecisionArchived(id: number, archived: boolean, conn: Db = db()): Promise<Decision> {
  const row = await conn
    .updateTable("decisions")
    .set({ archived_at: archived ? sql<Date>`coalesce(archived_at, now())` : null, updated_at: new Date() })
    .where("id", "=", id)
    .returningAll()
    .executeTakeFirst();
  if (!row) throw notFound();
  return present(row, await ownerTimeZone(conn));
}
