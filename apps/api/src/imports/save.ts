import { ENTRY_KIND_FOR_INPUT, type ImportNote, type InputKind } from "@second-self/shared";
import { sql } from "kysely";
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { config } from "../config";
import { randomKey, sha256 } from "../crypto";
import { db, json, type Db } from "../db";
import { preview } from "../domain/text";
import { durationMs } from "../media";
import { enqueueProcessing } from "../pipeline";
import { storage } from "../storage";
import { addDisplayCopy } from "./display";
import { ALREADY_HERE, wholeZip } from "./scan";
import { amendFound, countItems, dropCopies, dropZip, errorName, labelOf, roomBytes, sizeInWords, type ImportExtras, type ImportItem, type ImportRow, type StoredMedia } from "./store";
import { ImportError, type OpenExport } from "./types";
import { openExport } from "./zip";

// Makes the entries. It may be killed at any point and run again:
//
// - where a copy goes is written on its item before the copy is made, so the
//   next run writes over it and nothing is lost track of;
// - an entry, its inputs, its files and "this item is saved" are one transaction;
// - an entry saved but not yet handed to the pipeline is found by its own state;
// - the zip goes only when every item is settled, and after that is recorded.

/** The import is no longer this job's to work on. */
export class NotOurs extends Error {}

/** After this many tries an entry is left out. */
const TRIES = 2;
const HEIC = ["image/heic", "image/heif"];

const FULL = "The server's disk is full, so saving stopped. What is saved stays. Make room, then save again to carry on.";

export async function save(row: ImportRow, signal: AbortSignal): Promise<void> {
  await queueWaiting(row.id, signal);
  if ((await countItems(row.id, "pending")) > 0) {
    const zip = await wholeZip(row);
    await refuseWithoutRoom(row.id);
    await withCopyFolder((folder) =>
      storage().withLocalFile(zip.key, async (zipPath) => {
        // No dates are read this time, so the zone does not matter.
        const found = await openExport(zipPath, "UTC");
        try {
          await saveItems(row.id, found, folder, signal);
        } finally {
          await found.close();
        }
      }),
    );
  }
  signal.throwIfAborted();
  await finish(row);
}

/** A disk with no room left, whether it was the files' or the database's. */
export function isDiskFull(error: unknown): boolean {
  return ["ENOSPC", "EDQUOT", "53100"].includes((error as { code?: string } | null)?.code ?? "");
}

/**
 * Trouble that is not this entry's: the disk, the network, the database's
 * connection. It must not count against an entry, or a bad hour would leave out
 * everything it touched. The job is tried again instead.
 */
function isServerTrouble(error: unknown): boolean {
  const { code, syscall, message, $metadata } = error as { code?: string; syscall?: string; message?: string; $metadata?: unknown };
  if (syscall !== undefined || $metadata !== undefined) return true;
  // Postgres's own codes: five characters, the first two the kind of trouble.
  if (/^[0-9A-Z]{5}$/.test(code ?? "") && !code!.startsWith("E")) return /^(08|40|53|55|57|58|XX)/.test(code!);
  return /^E[A-Z]+$/.test(code ?? "") || /connection|timeout/i.test(message ?? "");
}

async function refuseWithoutRoom(importId: number): Promise<void> {
  const room = await roomBytes();
  if (room === null) return;
  const { rows } = await sql<{ needed: string | null }>`
    SELECT sum((one->>'byteSize')::numeric) AS needed FROM import_items, jsonb_array_elements(import_items.media) AS parts (one)
    WHERE import_id = ${importId} AND import_items.status = 'pending'
  `.execute(db());
  const needed = Number(rows[0]?.needed ?? 0);
  if (needed > room) {
    throw new ImportError(`The files with these entries need ${sizeInWords(needed)}, and the server has only ${sizeInWords(room)} to spare. Make room, then save again.`);
  }
}

/**
 * One folder for the copy under way. Its name is the same every time, so what a
 * killed run left there is cleared by the next; only one import works at a time.
 */
async function withCopyFolder<T>(work: (folder: string) => Promise<T>): Promise<T> {
  const folder = path.join(os.tmpdir(), `second-self-import-${sha256(config().databaseUrl).slice(0, 12)}`);
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { mode: 0o700 });
  try {
    return await work(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function saveItems(importId: number, found: OpenExport, folder: string, signal: AbortSignal): Promise<void> {
  let after = -1;
  for (;;) {
    signal.throwIfAborted();
    const item = (await db()
      .selectFrom("import_items")
      .selectAll()
      .where("import_id", "=", importId)
      .where("status", "=", "pending")
      .where("position", ">", after)
      .orderBy("position")
      .limit(1)
      .executeTakeFirst()) as ImportItem | undefined;
    if (!item) return;
    after = item.position;

    let entryId: number | null;
    try {
      entryId = await saveItem(item, found, folder, signal);
    } catch (error) {
      if (signal.aborted || error instanceof NotOurs) throw error;
      if (isDiskFull(error)) throw new ImportError(FULL);
      if (isServerTrouble(error)) throw error;
      console.warn(`import ${importId}: item ${item.id} could not be saved: ${errorName(error)}`);
      await failedOnce(item);
      continue;
    }
    if (entryId !== null) await handOver(entryId, signal);
  }
}

interface Copied {
  media: StoredMedia & { key: string };
  size: number;
  durationMs: number | null;
}

/** The new entry's id, or null when it was already here or nothing of it could come in. */
async function saveItem(item: ImportItem, found: OpenExport, folder: string, signal: AbortSignal): Promise<number | null> {
  const here = await db().selectFrom("entries").select("id").where("client_uid", "=", item.uid).executeTakeFirst();
  if (here) {
    await settle(item, async (tx) => alreadyHere(item, tx));
    return null;
  }

  const media = item.media.map((one) => ({ ...one, key: one.key ?? randomKey() }));
  if (media.length > 0) await db().updateTable("import_items").set({ media: json(media) }).where("id", "=", item.id).execute();

  const copied: Copied[] = [];
  const damaged: StoredMedia[] = [];
  for (const one of media) {
    signal.throwIfAborted();
    const temporary = path.join(folder, "file");
    try {
      const size = await found.copyOut(one.zipPath, temporary, signal);
      const length = one.kind === "image" ? null : (one.durationMs ?? (await durationMs(temporary)));
      signal.throwIfAborted();
      await storage().put(one.key, temporary, one.contentType);
      copied.push({ media: one, size, durationMs: length });
    } catch (error) {
      // The zip's own trouble with this one file. The rest of the entry still comes in.
      if (!(error instanceof ImportError)) throw error;
      damaged.push(one);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  signal.throwIfAborted();

  const body = item.body ?? "";
  const notes: ImportNote[] = damaged.map((one) => ({ occurred_on: item.occurred_on, what: labelOf(body), why: `${one.filename}: The file is damaged` }));
  if (!body.trim() && copied.length === 0) {
    await settle(item, (tx) => leaveOut(item, "It has no text, and the files with it could not come in", tx));
    return null;
  }

  return settle(item, async (tx) => {
    const kinds: InputKind[] = [...(body.trim() ? ["text" as const] : []), ...copied.map((one) => one.media.kind)];
    const entry = await tx
      .insertInto("entries")
      .values({
        kind: ENTRY_KIND_FOR_INPUT[kinds[0]!],
        origin: "imported",
        ai_mode: "off",
        client_uid: item.uid,
        occurred_on: item.occurred_on!,
        occurred_at: item.occurred_at,
        preview: preview(body),
      })
      .onConflict((conflict) => conflict.column("client_uid").doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!entry) {
      await alreadyHere(item, tx);
      return null;
    }

    let position = 0;
    if (body.trim()) await tx.insertInto("assets").values({ entry_id: entry.id, kind: "text", position: position++, body }).execute();
    for (const { media: one, size, durationMs: length } of copied) {
      const asset = await tx
        .insertInto("assets")
        .values({ entry_id: entry.id, kind: one.kind, position: position++, duration_ms: length })
        .returning("id")
        .executeTakeFirstOrThrow();
      await tx
        .insertInto("files")
        .values({ asset_id: asset.id, role: "original", key: one.key, filename: one.filename.slice(0, 255).toWellFormed(), content_type: one.contentType, byte_size: size })
        .execute();
    }

    const source = (item.source ?? {}) as { _import?: ImportExtras };
    const extras = { place: null, tags: [], starred: false, left_out: [], ...source._import };
    extras.left_out = [...extras.left_out, ...damaged.map((one) => one.filename)];
    await tx
      .updateTable("import_items")
      .set({ status: "saved", reason: null, entry_id: entry.id, source: json({ ...source, _import: extras }) })
      .where("id", "=", item.id)
      .execute();
    if (notes.length > 0) await amendFound(item.import_id, { notes }, tx);
    return entry.id;
  });
}

/** One transaction that settles an item, only while the import is still being saved and the item still waits. */
async function settle<T>(item: ImportItem, work: (tx: Db) => Promise<T>): Promise<T> {
  const result = await db()
    .transaction()
    .execute(async (tx) => {
      const row = await tx.selectFrom("imports").select("status").where("id", "=", item.import_id).forUpdate().executeTakeFirst();
      const waiting = await tx.selectFrom("import_items").select("id").where("id", "=", item.id).where("status", "=", "pending").executeTakeFirst();
      if (row?.status !== "saving" || !waiting) throw new NotOurs();
      return work(tx);
    });
  // Whatever was copied for one that is not saved. (A saved item's copies are its files.)
  await dropCopies(item.import_id, { itemId: item.id });
  return result;
}

async function alreadyHere(item: ImportItem, tx: Db): Promise<null> {
  await tx.updateTable("import_items").set({ status: "skipped", reason: ALREADY_HERE }).where("id", "=", item.id).execute();
  await amendFound(item.import_id, { entries: -1, already_here: 1 }, tx);
  return null;
}

async function leaveOut(item: ImportItem, why: string, tx: Db): Promise<void> {
  await tx.updateTable("import_items").set({ status: "skipped", reason: why }).where("id", "=", item.id).execute();
  await amendFound(item.import_id, { entries: -1, notes: [{ occurred_on: item.occurred_on, what: labelOf(item.body), why }] }, tx);
}

async function failedOnce(item: ImportItem): Promise<void> {
  await settle(item, async (tx) => {
    const attempts = item.attempts + 1;
    await tx.updateTable("import_items").set({ status: "failed", attempts, reason: "It could not be saved" }).where("id", "=", item.id).execute();
    if (attempts >= TRIES) await leaveOut(item, "It could not be saved, twice", tx);
  });
}

/** After the entry is committed: a picture browsers can show, then the free passes. */
async function handOver(entryId: number, signal: AbortSignal): Promise<void> {
  const pictures = await db()
    .selectFrom("files")
    .innerJoin("assets", "assets.id", "files.asset_id")
    .select(["assets.id as asset_id", "files.key", "files.filename", "files.content_type"])
    .where("assets.entry_id", "=", entryId)
    .where("files.role", "=", "original")
    .where("files.content_type", "in", HEIC)
    .where(({ not, exists, selectFrom }) => not(exists(selectFrom("files as made").select("made.id").whereRef("made.asset_id", "=", "assets.id").where("made.role", "=", "display"))))
    .orderBy("assets.position")
    .execute();
  for (const { asset_id, ...original } of pictures) {
    signal.throwIfAborted();
    await addDisplayCopy(asset_id!, original, signal);
  }
  signal.throwIfAborted();
  await enqueueProcessing(entryId, { background: true });
}

/** Entries an earlier run saved but did not hand to the pipeline: no chain ever began or ended on them. */
async function queueWaiting(importId: number, signal: AbortSignal): Promise<void> {
  const waiting = await db()
    .selectFrom("entries")
    .innerJoin("import_items", "import_items.entry_id", "entries.id")
    .select("entries.id")
    .where("import_items.import_id", "=", importId)
    .where("import_items.status", "=", "saved")
    // "failed": queueing it was refused, or the clean-up found it without a job.
    .where("entries.status", "in", ["saved", "failed"])
    .where("entries.pipeline_chain", "is", null)
    .where("entries.processed_at", "is", null)
    .orderBy("import_items.position")
    .execute();
  for (const { id } of waiting) {
    signal.throwIfAborted();
    await handOver(id, signal);
  }
}

/** Every item has had its turn. The zip stays while one that failed may be tried again. */
async function finish(row: ImportRow): Promise<void> {
  await dropCopies(row.id);
  const settled = await db()
    .transaction()
    .execute(async (tx) => {
      const now = await tx.selectFrom("imports").select("status").where("id", "=", row.id).forUpdate().executeTakeFirst();
      if (now?.status !== "saving") throw new NotOurs();
      if ((await countItems(row.id, "pending", tx)) > 0) throw new Error("Items are still waiting");
      await tx.updateTable("imports").set({ status: "saved", status_detail: null, updated_at: new Date() }).where("id", "=", row.id).execute();
      return (await countItems(row.id, "failed", tx)) === 0;
    });
  if (!settled || row.file_id === null) return;
  // Saved is saved: a zip that will not go now goes with the hourly clean-up.
  await dropZip(row.file_id).catch((error) => console.error(`import ${row.id}: its zip could not be removed yet: ${errorName(error)}`));
}
