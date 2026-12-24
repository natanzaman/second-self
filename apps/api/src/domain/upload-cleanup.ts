import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { sql } from "kysely";
import { db } from "../db";
import { sweepImports } from "../imports/store";
import { storage } from "../storage";
import { LocalStorage, UPLOAD_SECONDS } from "../storage/local";

// Uploads that can never become an entry, cleared away every hour.
//
// Raw files are never removed. An upload whose bytes fully landed is kept
// however old it is and whether or not an entry uses it yet: the phone's
// offline outbox can hold its signed id for days before it makes the entry.
// What goes is only what can never complete:
//
// - a files row with no input whose bytes never landed, or landed short, once
//   its upload link has expired (a day on local disk, an hour for a bucket),
//   with a day more so a send already under way when the link expired can end;
// - the zip of an import that no longer needs it (src/imports/store.ts), whole
//   or not: it is a container, and everything read from it is kept elsewhere;
// - a `.part` file a local upload left behind, untouched for a day.

export const UPLOAD_CLEANUP_JOB = "uploads.cleanup";
export const UPLOAD_CLEANUP_CRON = "23 * * * *";

/** An upload row older than this can no longer be sent to. */
const ABANDONED_SECONDS = UPLOAD_SECONDS + 24 * 60 * 60;
/** A partial upload untouched this long has stopped. */
const STALE_PARTIAL_MS = 24 * 60 * 60 * 1000;
const PAGE = 200;

export async function sweepAbandonedUploads(): Promise<{ files: number; partials: number; zips: number }> {
  const files = await sweepRows();
  const partials = await sweepPartials();
  if (files + partials > 0) console.info(`upload clean-up: removed ${files} abandoned upload(s) and ${partials} partial file(s)`);
  const zips = await sweepImports();
  return { files, partials, zips };
}

async function sweepRows(): Promise<number> {
  let removed = 0;
  let after = 0;
  for (;;) {
    const rows = await db()
      .selectFrom("files")
      .select(["id", "key", "byte_size"])
      .where("asset_id", "is", null)
      .where("role", "=", "original")
      .where("created_at", "<", sql<Date>`now() - make_interval(secs => ${ABANDONED_SECONDS})`)
      .where("id", ">", after)
      .orderBy("id")
      .limit(PAGE)
      .execute();
    for (const row of rows) {
      let landed: { size: number } | null;
      try {
        landed = await storage().statStrict(row.key);
      } catch (error) {
        // Could not tell whether the bytes landed: leave it for a later round.
        console.error(`upload clean-up: could not check file ${row.id}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).constructor.name}`);
        continue;
      }
      // Whole: it may yet become an entry. Kept.
      if (landed && landed.size === row.byte_size) continue;
      if (landed) await storage().discardIncomplete(row.key);
      const deleted = await db().deleteFrom("files").where("id", "=", row.id).where("asset_id", "is", null).executeTakeFirst();
      removed += Number(deleted.numDeletedRows);
    }
    if (rows.length < PAGE) return removed;
    after = rows.at(-1)!.id;
  }
}

async function sweepPartials(): Promise<number> {
  const local = storage();
  if (!(local instanceof LocalStorage)) return 0;
  let names: string[];
  try {
    names = await readdir(local.root, { recursive: true });
  } catch {
    return 0; // nothing stored yet
  }
  let removed = 0;
  const cutoff = Date.now() - STALE_PARTIAL_MS;
  for (const name of names) {
    if (!name.endsWith(".part")) continue;
    const file = path.join(local.root, name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || info.mtimeMs >= cutoff) continue;
    await rm(file, { force: true });
    removed += 1;
  }
  return removed;
}
