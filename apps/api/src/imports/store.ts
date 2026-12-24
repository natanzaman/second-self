import type { ImportFound, ImportNote, JournalImport } from "@second-self/shared";
import { sql, type Selectable } from "kysely";
import { db, json, type Db } from "../db";
import type { Database, FileRow } from "../db/schema";
import { MAX_BYTES, createImportZip } from "../domain/files";
import { HttpError, notFound } from "../errors";
import { getQueue } from "../pipeline";
import { storage } from "../storage";
import { UPLOAD_SECONDS } from "../storage/local";
import { readingOf } from "./reading";
import { firstWords, plainName, type ParsedMedia } from "./types";

// The records of an import: what may be asked of one and when, and what has to
// be cleared away. The work itself is in scan.ts and save.ts, run by jobs.ts.
//
// Only this module and those drop files, and only two kinds: an import's own
// zip, and a copy taken out of it for an entry that was not saved.

export type ImportRow = Selectable<Database["imports"]>;
export type ImportItem = Omit<Selectable<Database["import_items"]>, "media"> & { media: StoredMedia[] };

/** `media` of an import item. The key is where its copy goes, recorded before a byte is written, so no copy is ever lost track of. */
export type StoredMedia = ParsedMedia & { key?: string };

/** `source._import` of an import item: what the entry says of where it came from. Beside it is the export's own record. */
export interface ImportExtras {
  place: string | null;
  tags: string[];
  starred: boolean;
  /** Files that were with it but could not come in, by name. */
  left_out: string[];
}

export const IMPORT_JOBS = { scan: "imports.scan", save: "imports.save" } as const;

/** Notes listed in `found`; the rest are only counted. */
export const MAX_NOTES = 100;
export const HEIC = ["image/heic", "image/heif"];
/** Kept free on the server's disk, for the database and for new entries. */
const RESERVE_BYTES = 1024 ** 3;
/** A scan or save touches its import at least this often while it works. */
export const BEAT_MS = 30_000;
/** One not touched for this long has no job left: a waiting retry is at most ten minutes off. */
const STALE_MINUTES = 30;
/** An upload link has expired by then, with a day more for a send that was under way (see domain/upload-cleanup.ts). */
const LINK_OVER_SECONDS = UPLOAD_SECONDS + 24 * 60 * 60;
const UPLOADING_DAYS = 2;
/** One request at a time decides whether a scan or save may start. */
const START_LOCK = 727276;

export const SCAN_STOPPED = "Looking through the zip stopped unexpectedly. Try again.";
export const SAVE_STOPPED = "Saving stopped unexpectedly. What is saved stays. Save again to carry on.";

const conflict = (message: string) => new HttpError(409, "conflict", message);

/** What went wrong, for a log: never a message, which can quote journal text. */
export function errorName(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const name = error instanceof Error ? error.constructor.name : typeof error;
  return typeof code === "string" && /^\w{1,40}$/.test(code) ? `${name} ${code}` : name;
}

/** Bytes that files may still take up; null when they are kept where there is no limit. */
export async function roomBytes(): Promise<number | null> {
  const free = await storage().freeBytes();
  return free === null ? null : Math.max(0, free - RESERVE_BYTES);
}

/** The least counted for the JPEG made beside a HEIC photo: a small HEIC can make a larger JPEG. */
const JPEG_BYTES = 500_000;

/** Bytes these files take up once saved, with an estimate for the JPEG made beside each HEIC photo (see display.ts): as large again. */
export function bytesNeeded(media: Pick<ParsedMedia, "contentType" | "byteSize">[]): number {
  return media.reduce((sum, one) => sum + one.byteSize + (HEIC.includes(one.contentType) ? Math.max(one.byteSize, JPEG_BYTES) : 0), 0);
}

export function sizeInWords(bytes: number): string {
  const [size, unit] = bytes >= 1e9 ? [bytes / 1e9, "GB"] : [bytes / 1e6, "MB"];
  return `${size >= 10 ? Math.round(size) : Math.max(0.1, Math.round(size * 10) / 10)} ${unit}`;
}

// --- reading -------------------------------------------------------------------------

export async function findImport(id: number, conn: Db = db()): Promise<ImportRow> {
  const row = await conn.selectFrom("imports").selectAll().where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound();
  return row;
}

export async function presentImport(row: ImportRow): Promise<JournalImport> {
  const counts = await db()
    .selectFrom("import_items")
    .select(["status", (eb) => eb.fn.countAll<string>().as("count")])
    .where("import_id", "=", row.id)
    .where("status", "in", ["saved", "failed"])
    .groupBy("status")
    .execute();
  const count = (status: string) => Number(counts.find((one) => one.status === status)?.count ?? 0);
  return {
    id: row.id,
    source: row.source,
    filename: row.filename,
    status: row.status,
    status_detail: row.status_detail,
    created_at: row.created_at.toISOString(),
    // Until they are saved the room is what counts, and it changes: he may have made some.
    found: row.found && row.status === "scanned" ? { ...row.found, room_bytes: await roomBytes() } : row.found,
    saved: count("saved"),
    failed: count("failed"),
    undone_at: row.undone_at?.toISOString() ?? null,
    reading: await readingOf(row.id),
  };
}

export async function listImports(): Promise<JournalImport[]> {
  const rows = await db().selectFrom("imports").selectAll().where("status", "<>", "uploading").orderBy("id", "desc").execute();
  const list: JournalImport[] = [];
  for (const row of rows) list.push(await presentImport(row));
  return list;
}

export async function countItems(importId: number, status: ImportItem["status"], conn: Db = db()): Promise<number> {
  const row = await conn
    .selectFrom("import_items")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("import_id", "=", importId)
    .where("status", "=", status)
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

// --- asking for work -----------------------------------------------------------------

export async function startImport(filename: string, byteSize: number): Promise<{ row: ImportRow; file: FileRow }> {
  if (byteSize > MAX_BYTES) throw new HttpError(422, "too_large", "That zip is larger than 4 GB. Export a shorter range and bring it in piece by piece.");
  const room = await roomBytes();
  if (room !== null && byteSize > room) {
    throw new HttpError(422, "no_room", `That zip is ${sizeInWords(byteSize)}, and the server has only ${sizeInWords(room)} to spare. Export a shorter range.`);
  }
  const name = plainName(filename) || "export.zip";
  return db()
    .transaction()
    .execute(async (tx) => {
      const file = await createImportZip(name, byteSize, tx);
      const row = await tx.insertInto("imports").values({ filename: name, file_id: file.id }).returningAll().executeTakeFirstOrThrow();
      return { row, file };
    });
}

/** Asks for the zip to be looked through. Asked again while that runs, it changes nothing. */
export async function requestScan(id: number): Promise<ImportRow> {
  return start(id, "scanning", async (row) => {
    if (row.found || !["uploading", "failed"].includes(row.status)) throw conflict("This zip has already been looked through.");
  });
}

/** Asks for the entries to be saved, or for the rest of them. */
export async function requestSave(id: number): Promise<ImportRow> {
  return start(id, "saving", async (row, tx) => {
    if (!row.found) throw conflict("The zip has to be looked through before its entries can be saved.");
    if (row.undone_at) throw conflict("This import was undone. Bring its entries back before saving the rest.");
    if (row.status === "saved" && (await countItems(id, "failed", tx)) === 0) throw conflict("Everything in this import is already saved.");
    // Those that failed once get their second try, and only when it is asked for.
    await tx.updateTable("import_items").set({ status: "pending" }).where("import_id", "=", id).where("status", "=", "failed").execute();
  });
}

/**
 * One scan or save at a time, over all imports: memory and disk are small. The
 * job is queued before the new status is committed, so an import is never left
 * waiting for a job that does not exist; a job picked up early waits for the commit.
 */
async function start(id: number, status: "scanning" | "saving", check: (row: ImportRow, tx: Db) => Promise<void>): Promise<ImportRow> {
  await failStale();
  return db()
    .transaction()
    .execute(async (tx) => {
      await sql`SELECT pg_advisory_xact_lock(${START_LOCK})`.execute(tx);
      const row = await tx.selectFrom("imports").selectAll().where("id", "=", id).forUpdate().executeTakeFirst();
      if (!row) throw notFound();
      if (row.status === status) return row;
      if (row.status === "scanning" || row.status === "saving") throw conflict("This import is still being worked on. Wait until that has finished.");
      const other = await tx.selectFrom("imports").select("id").where("status", "in", ["scanning", "saving"]).executeTakeFirst();
      if (other) throw new HttpError(409, "busy", "Another import is being worked on. Wait until it has finished, then try again.");
      await check(row, tx);
      const next = await tx
        .updateTable("imports")
        .set({ status, status_detail: null, updated_at: new Date() })
        .where("id", "=", id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await getQueue().send(status === "scanning" ? IMPORT_JOBS.scan : IMPORT_JOBS.save, { importId: id }, { background: true });
      return next;
    });
}

/** Forgets an import nothing was saved from, and its zip. */
export async function removeImport(id: number): Promise<void> {
  const fileId = await db()
    .transaction()
    .execute(async (tx) => {
      const row = await tx.selectFrom("imports").selectAll().where("id", "=", id).forUpdate().executeTakeFirst();
      if (!row) throw notFound();
      if (row.status === "scanning" || row.status === "saving") throw conflict("This import is still being worked on. Wait until that has finished.");
      if ((await countItems(id, "saved", tx)) > 0) throw conflict("Entries from this import are saved, so it cannot be forgotten. You can undo it instead.");
      await dropCopies(id, { conn: tx, strict: true });
      await tx.deleteFrom("imports").where("id", "=", id).execute();
      return row.file_id;
    });
  if (fileId !== null) await dropZip(fileId).catch((error) => console.error(`import ${id}: its zip could not be removed yet: ${errorName(error)}`));
}

/** The import's own job says it failed. Copies made for entries that are not saved go: a later save makes them again. */
export async function failImport(id: number, was: "scanning" | "saving", detail: string): Promise<void> {
  await db().transaction().execute(async (tx) => {
    const failed = await tx.updateTable("imports").set({ status: "failed", status_detail: detail, updated_at: new Date() }).where("id", "=", id).where("status", "=", was).returning("id").executeTakeFirst();
    if (failed) await dropCopies(id, { conn: tx });
  });
}

// --- what the scan found, kept true while saving ------------------------------------

/** Call in the transaction that settles an item. */
export async function amendFound(importId: number, change: { entries?: number; already_here?: number; notes?: ImportNote[] }, tx: Db): Promise<void> {
  const row = await tx.selectFrom("imports").select("found").where("id", "=", importId).forUpdate().executeTakeFirstOrThrow();
  if (!row.found) return;
  const notes = change.notes ?? [];
  const found: ImportFound = {
    ...row.found,
    entries: row.found.entries + (change.entries ?? 0),
    already_here: row.found.already_here + (change.already_here ?? 0),
    left_out: row.found.left_out + notes.length,
    notes: [...row.found.notes, ...notes].slice(0, MAX_NOTES),
  };
  await tx.updateTable("imports").set({ found: json(found) }).where("id", "=", importId).execute();
}

/** What a note calls an entry. */
export const labelOf = (body: string | null) => firstWords(body ?? "") || "An entry with no words";

// --- clearing away -------------------------------------------------------------------

/**
 * Removes the copies made for this import's unsaved items (or one of them),
 * never one that a files row has. One that will not go is still written on its
 * item, for the next time; `strict` throws, for when the items themselves go.
 */
export async function dropCopies(importId: number, { conn = db(), itemId = null, strict = false }: { conn?: Db; itemId?: number | null; strict?: boolean } = {}): Promise<void> {
  const { rows } = await sql<{ key: string }>`
    SELECT one->>'key' AS key FROM import_items, jsonb_array_elements(import_items.media) AS parts (one)
    WHERE import_id = ${importId} AND import_items.status <> 'saved' AND one->>'key' IS NOT NULL
      AND (${itemId}::bigint IS NULL OR import_items.id = ${itemId}::bigint)
      AND NOT EXISTS (SELECT 1 FROM files WHERE files.key = one->>'key')
  `.execute(conn);
  for (const { key } of rows) {
    try {
      await storage().discardIncomplete(key);
    } catch (error) {
      if (strict) throw error;
      console.error(`import ${importId}: a copy could not be removed yet: ${errorName(error)}`);
    }
  }
}

/**
 * Removes a zip and its row. While the zip has not landed and its link still
 * works, both are left for the hourly clean-up: a send under way would
 * otherwise leave a file that nothing knows of.
 */
export async function dropZip(fileId: number): Promise<boolean> {
  return db()
    .transaction()
    .execute(async (tx) => {
      const file = await tx.selectFrom("files").selectAll().where("id", "=", fileId).forUpdate().executeTakeFirst();
      if (!file) return false;
      const landed = await storage().statStrict(file.key);
      const linkOver = file.created_at.getTime() < Date.now() - LINK_OVER_SECONDS * 1000;
      if (landed?.size !== file.byte_size && !linkOver) return false;
      await storage().discardImportZip(file);
      await tx.deleteFrom("files").where("id", "=", file.id).execute();
      return true;
    });
}

/** Marks failed a scan or save whose job is gone for good, so it can be asked for again. */
async function failStale(): Promise<void> {
  const stale = await db()
    .selectFrom("imports")
    .select(["id", "status"])
    .where("status", "in", ["scanning", "saving"])
    .where("updated_at", "<", sql<Date>`now() - make_interval(mins => ${STALE_MINUTES})`)
    .execute();
  for (const { id, status } of stale) {
    if (status === "scanning") await failImport(id, status, SCAN_STOPPED);
    if (status === "saving") await failImport(id, status, SAVE_STOPPED);
  }
}

/** Every hour, with the other uploads: returns how many zips went. */
export async function sweepImports(): Promise<number> {
  await failStale();
  await db()
    .deleteFrom("imports")
    .where("status", "=", "uploading")
    .where("created_at", "<", sql<Date>`now() - make_interval(days => ${UPLOADING_DAYS})`)
    .execute();

  // Wanted no more: its import is gone, or every entry of it is settled.
  const { rows } = await sql<{ id: number }>`
    SELECT f.id FROM files f WHERE f.role = 'import_zip' AND f.asset_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM imports i WHERE i.file_id = f.id AND (
        i.status <> 'saved' OR EXISTS (SELECT 1 FROM import_items t WHERE t.import_id = i.id AND t.status IN ('pending', 'failed'))))
    ORDER BY f.id
  `.execute(db());
  let removed = 0;
  for (const { id } of rows) {
    try {
      if (await dropZip(id)) removed += 1;
    } catch (error) {
      console.error(`upload clean-up: could not remove import zip ${id}: ${errorName(error)}`);
    }
  }
  if (removed > 0) console.info(`upload clean-up: removed ${removed} import zip(s)`);
  return removed;
}
