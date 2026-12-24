import { sql } from "kysely";
import { db, type Db } from "../db";
import { RESOLVE_LOCK } from "../domain/entities";
import { recomputeEntities, recomputeLinks } from "../domain/extraction";
import { HttpError } from "../errors";
import { UNDONE, pauseReading } from "./reading";
import { countItems, findImport, type ImportRow } from "./store";

// Undo archives everything an import made, with one time that is kept on the
// import; redo brings back exactly what has that time. So an entry archived by
// hand, before or after, stays as its owner left it. Nothing is deleted.

export async function undoImport(id: number): Promise<ImportRow> {
  await undoable(await findImport(id));
  // Paused first, so no entry is started while they are being archived.
  await pauseReading(id, UNDONE);
  return change(id, async (tx, row) => {
    if (row.undone_at) return;
    // Later than any time these entries were archived at by hand, so that it is this undo's alone.
    const { rows } = await sql<{ last: Date | null }>`SELECT max(archived_at) AS last FROM entries WHERE id IN (${entriesOf(id)})`.execute(tx);
    const at = new Date(Math.max(Date.now(), (rows[0]?.last?.getTime() ?? 0) + 1));
    await sql`UPDATE entries SET archived_at = ${at}, updated_at = now() WHERE archived_at IS NULL AND id IN (${entriesOf(id)})`.execute(tx);
    await tx.updateTable("imports").set({ undone_at: at, updated_at: new Date() }).where("id", "=", id).execute();
  });
}

export async function redoImport(id: number): Promise<ImportRow> {
  return change(id, async (tx, row) => {
    if (!row.undone_at) return;
    const read_detail = row.read_detail === UNDONE ? "It stopped when this import was undone." : row.read_detail;
    await sql`UPDATE entries SET archived_at = NULL, updated_at = now() WHERE archived_at = ${row.undone_at} AND id IN (${entriesOf(id)})`.execute(tx);
    await tx.updateTable("imports").set({ undone_at: null, read_detail, updated_at: new Date() }).where("id", "=", id).execute();
  });
}

const entriesOf = (importId: number) => sql`SELECT entry_id FROM import_items WHERE import_id = ${importId} AND status = 'saved'`;

async function undoable(row: ImportRow, conn: Db = db()): Promise<void> {
  if (row.status === "scanning" || row.status === "saving") throw new HttpError(409, "conflict", "This import is still being worked on. Wait until that has finished.");
  if ((await countItems(row.id, "saved", conn)) === 0) throw new HttpError(409, "conflict", "Nothing from this import has been saved.");
}

async function change(id: number, work: (tx: Db, row: ImportRow) => Promise<void>): Promise<ImportRow> {
  await db()
    .transaction()
    .execute(async (tx) => {
      // The recount touches many people at once: taking turns with resolve and merges avoids a deadlock (see setArchived).
      await sql`SELECT pg_advisory_xact_lock(${RESOLVE_LOCK})`.execute(tx);
      const row = await tx.selectFrom("imports").selectAll().where("id", "=", id).forUpdate().executeTakeFirst();
      await undoable(row ?? (await findImport(id, tx)), tx);
      await work(tx, row!);
      // Each person or thing once, however many of the entries mention it.
      const { rows } = await sql<{ id: number }>`SELECT DISTINCT entity_id AS id FROM mentions WHERE entry_id IN (${entriesOf(id)}) ORDER BY 1`.execute(tx);
      const ids = rows.map((one) => one.id);
      await recomputeEntities(ids, tx);
      await recomputeLinks(ids, tx);
    });
  return findImport(id);
}
