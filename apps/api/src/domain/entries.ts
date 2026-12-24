import { ENTRY_KIND_FOR_INPUT, type EntryKind, type EntryOrigin, type InputKind } from "@second-self/shared";
import { sql } from "kysely";
import { db, type Db } from "../db";
import type { AssetRow, EntryRow, FileRow } from "../db/schema";
import { HttpError, invalid, notFound } from "../errors";
import { RESOLVE_LOCK } from "./entities";
import { ownerTimeZone, refreshEntitiesForEntry } from "./extraction";
import { confirmUpload, unrecognisedUpload } from "./files";
import { preview } from "./text";
import { isDate } from "./time";
import { dayIn } from "./when";

// One journal entry. Every entry is a session: started live in the app or
// imported from a file, and able to take more inputs afterwards.

export interface InputParams {
  kind?: InputKind;
  text?: string;
  signed_id?: string;
  client_uid?: string;
  duration_ms?: number;
  captured_at?: string;
}

export interface EntryParams {
  kind?: EntryKind;
  origin?: EntryOrigin;
  occurred_on?: string;
  occurred_at?: string;
  client_uid?: string;
  inputs: InputParams[];
}

/** One submitted input (typed text, or a finished upload), checked and ready to become an asset. */
interface PreparedInput {
  kind: InputKind;
  body: string | null;
  file: FileRow | null;
  params: InputParams;
}

function kindForContentType(contentType: string | null): InputKind | null {
  const type = contentType ?? "";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("image/")) return "image";
  return null;
}

async function prepare(params: InputParams, conn: Db): Promise<PreparedInput> {
  if (params.signed_id) {
    const file = await confirmUpload(params.signed_id, conn);
    const requested = params.kind && params.kind !== "text" ? params.kind : null;
    const kind = requested ?? kindForContentType(file.content_type);
    if (!kind) throw invalid("That file is not audio, video or an image.");
    return { kind, body: null, file, params };
  }

  const body = String(params.text ?? "").replace(/\r\n/g, "\n");
  if (!body.trim()) throw invalid("Body can't be blank");
  return { kind: "text", body, file: null, params };
}

async function insertAsset(entryId: number, input: PreparedInput, position: number, role: "original" | "addition", conn: Db): Promise<AssetRow> {
  const asset = await conn
    .insertInto("assets")
    .values({
      entry_id: entryId,
      kind: input.kind,
      role,
      position,
      body: input.body,
      client_uid: input.params.client_uid || null,
      duration_ms: input.params.duration_ms ?? null,
      captured_at: input.params.captured_at ? new Date(input.params.captured_at) : null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  if (input.file) {
    // Only while no other input has it: two saves can both have found it free.
    const attached = await conn
      .updateTable("files")
      .set({ asset_id: asset.id, role: "original" })
      .where("id", "=", input.file.id)
      .where("asset_id", "is", null)
      .returning("id")
      .executeTakeFirst();
    if (!attached) throw unrecognisedUpload();
  }
  return asset;
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string }).code === "23505";
}

/** The calendar day it is now where the owner lives. */
export async function today(conn: Db = db()): Promise<string> {
  return dayIn(await ownerTimeZone(conn));
}

export async function findEntry(id: number, conn: Db = db()): Promise<EntryRow> {
  const entry = Number.isInteger(id) ? await conn.selectFrom("entries").selectAll().where("id", "=", id).executeTakeFirst() : undefined;
  if (!entry) throw notFound();
  return entry;
}

export async function findAsset(id: number, conn: Db = db()): Promise<AssetRow> {
  const asset = Number.isInteger(id) ? await conn.selectFrom("assets").selectAll().where("id", "=", id).executeTakeFirst() : undefined;
  if (!asset) throw notFound();
  return asset;
}

export async function entryAssets(entryId: number, conn: Db = db()): Promise<AssetRow[]> {
  return conn.selectFrom("assets").selectAll().where("entry_id", "=", entryId).orderBy("position").orderBy("id").execute();
}

/**
 * Saved before processed: the entry and its raw inputs are committed here, and
 * only then is any background work queued. Safe to repeat: the same client_uid
 * returns the entry that was already saved.
 */
export async function createEntry(params: EntryParams): Promise<{ entry: EntryRow; created: boolean }> {
  const existing = params.client_uid ? await db().selectFrom("entries").selectAll().where("client_uid", "=", params.client_uid).executeTakeFirst() : undefined;
  if (existing) return { entry: existing, created: false };
  // The phone's outbox sends an addition to an entry with its item id as the
  // input's client_uid. If the phone lost track of having sent it, the same id
  // comes back as a new entry: that capture is already saved, on that entry.
  const addition = params.client_uid ? await db().selectFrom("assets").select("entry_id").where("client_uid", "=", params.client_uid).executeTakeFirst() : undefined;
  if (addition) return { entry: await findEntry(addition.entry_id), created: false };
  if (params.inputs.length === 0) throw new HttpError(400, "missing", "An entry needs at least one input.");

  try {
    const entry = await db()
      .transaction()
      .execute(async (tx) => {
        const inputs: PreparedInput[] = [];
        for (const input of params.inputs) inputs.push(await prepare(input, tx));

        const entry = await tx
          .insertInto("entries")
          .values({
            kind: params.kind ?? ENTRY_KIND_FOR_INPUT[inputs[0]!.kind],
            origin: params.origin ?? "live",
            occurred_on: params.occurred_on ?? (await today(tx)),
            occurred_at: params.occurred_at ? new Date(params.occurred_at) : null,
            client_uid: params.client_uid || null,
            // Typed text is readable the instant it is saved, before any processing.
            preview: preview(inputs.filter((input) => input.kind === "text").map((input) => input.body).join(" ")),
          })
          .returningAll()
          .executeTakeFirstOrThrow();

        for (const [index, input] of inputs.entries()) await insertAsset(entry.id, input, index, "original", tx);
        return entry;
      });
    return { entry, created: true };
  } catch (error) {
    // Two copies of the same save raced; the other one won. The loser may also
    // find its upload already taken, by the winner.
    if ((isUniqueViolation(error) || error instanceof HttpError) && params.client_uid) {
      const winner = await db().selectFrom("entries").selectAll().where("client_uid", "=", params.client_uid).executeTakeFirst();
      if (winner) return { entry: winner, created: false };
    }
    throw error;
  }
}

/** Any session can take extra notes afterwards for context. */
export async function addInput(entryId: number, params: InputParams): Promise<{ entry: EntryRow; added: boolean }> {
  const entry = await findEntry(entryId);
  const saved = async (conn: Db) =>
    params.client_uid ? await conn.selectFrom("assets").select("entry_id").where("client_uid", "=", params.client_uid).executeTakeFirst() : undefined;
  const existing = await saved(db());
  if (existing) return { entry: await findEntry(existing.entry_id), added: false };

  const raced = await db()
    .transaction()
    .execute(async (tx) => {
      await tx.selectFrom("entries").select("id").where("id", "=", entry.id).forUpdate().executeTakeFirstOrThrow();
      // The same addition may have been saved while this one waited for the entry.
      const winner = await saved(tx);
      if (winner) return winner;
      const input = await prepare(params, tx);
      const last = await tx.selectFrom("assets").select((eb) => eb.fn.max("position").as("position")).where("entry_id", "=", entry.id).executeTakeFirst();
      await insertAsset(entry.id, input, (last?.position ?? -1) + 1, "addition", tx);
      return null;
    });
  if (raced) return { entry: await findEntry(raced.entry_id), added: false };
  return { entry: await setStatus(entry.id, "processing"), added: true };
}

export async function setStatus(entryId: number, status: "processing" | "ready" | "failed", detail: string | null = null, conn: Db = db()): Promise<EntryRow> {
  return conn
    .updateTable("entries")
    .set({ status, status_detail: detail, updated_at: new Date(), ...(status === "processing" ? {} : { processed_at: new Date() }) })
    .where("id", "=", entryId)
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** The entry's text as it currently reads: each input's current transcript, in input order. */
export async function currentText(entryId: number, conn: Db = db()): Promise<string> {
  const rows = await conn
    .selectFrom("transcripts")
    .innerJoin("assets", "assets.id", "transcripts.asset_id")
    .select("transcripts.text")
    .where("transcripts.entry_id", "=", entryId)
    .where("transcripts.current", "=", true)
    .orderBy("assets.position")
    .orderBy("assets.id")
    .execute();
  return rows.map((row) => row.text).join("\n\n");
}

export async function refreshPreview(entryId: number, conn: Db = db()): Promise<void> {
  await conn.updateTable("entries").set({ preview: preview(await currentText(entryId, conn)) }).where("id", "=", entryId).execute();
}

/** Nothing is deleted, only archived. */
export async function setArchived(entry: EntryRow, archived: boolean, conn: Db = db()): Promise<EntryRow> {
  if (archived === (entry.archived_at !== null)) return entry;
  const work = async (tx: Db) => {
    // The recount touches several people at once: taking turns with resolve and merges avoids a deadlock.
    await sql`SELECT pg_advisory_xact_lock(${RESOLVE_LOCK})`.execute(tx);
    const updated = await tx
      .updateTable("entries")
      .set({ archived_at: archived ? new Date() : null, updated_at: new Date() })
      .where("id", "=", entry.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    // An archived entry's mentions stop counting toward the people and things it mentions.
    await refreshEntitiesForEntry(entry.id, tx);
    return updated;
  };
  return conn.isTransaction ? work(conn) : conn.transaction().execute(work);
}

export interface TimelineQuery {
  archived?: boolean;
  on?: string;
  cursor?: string;
  limit: number;
}

/** The timeline: every entry in order of the date it is about, newest first. */
export async function timeline(query: TimelineQuery, conn: Db = db()): Promise<{ entries: EntryRow[]; nextCursor: string | null }> {
  let scope = conn.selectFrom("entries").selectAll();
  scope = query.archived ? scope.where("archived_at", "is not", null) : scope.where("archived_at", "is", null);
  if (query.on) scope = scope.where("occurred_on", "=", query.on);
  if (query.cursor) {
    const [date, id] = query.cursor.split("_");
    if (!isDate(date) || !/^\d{1,15}$/.test(id ?? "")) throw invalid("That cursor is not valid.");
    scope = scope.where(sql<boolean>`(occurred_on, id) < (${date}::date, ${Number(id)})`);
  }

  const rows = await scope.orderBy("occurred_on", "desc").orderBy("id", "desc").limit(query.limit + 1).execute();
  const entries = rows.slice(0, query.limit);
  const last = entries[entries.length - 1];
  return { entries, nextCursor: rows.length > query.limit && last ? `${last.occurred_on}_${last.id}` : null };
}
