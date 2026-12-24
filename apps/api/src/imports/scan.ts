import type { ImportFound, ImportNote } from "@second-self/shared";
import { sql } from "kysely";
import { db, json } from "../db";
import type { FileRow } from "../db/schema";
import { ownerTimeZone } from "../domain/extraction";
import { truncateWords } from "../domain/text";
import { storage } from "../storage";
import { MAX_NOTES, bytesNeeded, labelOf, roomBytes, type ImportExtras, type ImportRow } from "./store";
import { ImportError, type Parsed, type ParsedEntry, type ParsedMedia } from "./types";
import { openExport } from "./zip";

// Looks through an export and saves nothing of it as an entry: one item for
// each entry, and what the owner needs to see before he decides.

/** Items are written this many at a time, or sooner when their text is long. */
const BATCH = 200;
const BATCH_BYTES = 4 * 1024 * 1024;
const SAMPLE_LENGTH = 600;

const ZIP_GONE = "The zip is no longer on the server. Bring it in again.";

/** The zip of an import, whole. */
export async function wholeZip(row: ImportRow): Promise<FileRow> {
  const file = row.file_id === null ? undefined : await db().selectFrom("files").selectAll().where("id", "=", row.file_id).executeTakeFirst();
  if (!file) throw new ImportError(ZIP_GONE);
  const landed = await storage().statStrict(file.key);
  if (!landed) throw new ImportError(row.found ? ZIP_GONE : "The zip did not arrive. Send it again.");
  if (landed.size !== file.byte_size) throw new ImportError("The zip did not arrive whole. Send it again.");
  return file;
}

export async function scan(row: ImportRow, signal: AbortSignal): Promise<void> {
  const file = await wholeZip(row);
  const zone = await ownerTimeZone();
  // From the start again, whatever an earlier look left.
  await db().deleteFrom("import_items").where("import_id", "=", row.id).execute();

  await storage().withLocalFile(file.key, async (path) => {
    const found = await openExport(path, zone);
    try {
      const tally = new Tally(row.id);
      for await (const one of found.entries()) {
        signal.throwIfAborted();
        await tally.add(one);
      }
      await tally.flush();
      const result = await tally.result();
      signal.throwIfAborted();
      await db()
        .updateTable("imports")
        .set({ status: "scanned", status_detail: null, source: found.source, found: json(result), updated_at: new Date() })
        .where("id", "=", row.id)
        .where("status", "=", "scanning")
        .execute();
    } finally {
      await found.close();
    }
  });
}

interface Waiting {
  position: number;
  entry: ParsedEntry;
}

/** Writes the items and counts what they hold. */
class Tally {
  private position = 0;
  private seen = new Set<string>();
  private waiting: Waiting[] = [];
  private waitingBytes = 0;
  private counts = { entries: 0, photos: 0, recordings: 0, films: 0, file_bytes: 0, needed_bytes: 0, already_here: 0, left_out: 0 };
  private notes: ImportNote[] = [];

  constructor(private readonly importId: number) {}

  async add(one: Parsed): Promise<void> {
    const position = this.position++;
    if ("skipped" in one) return this.leaveOut(position, one.skipped);
    const { entry } = one;
    if (this.seen.has(entry.uid)) {
      return this.leaveOut(position, { occurred_on: entry.occurredOn, what: labelOf(entry.body), why: "It is in this export twice, and comes in once" });
    }
    this.seen.add(entry.uid);
    this.waiting.push({ position, entry });
    this.waitingBytes += entry.body.length * 2 + JSON.stringify(entry.source).length;
    if (this.waiting.length >= BATCH || this.waitingBytes >= BATCH_BYTES) await this.flush();
  }

  private note(note: ImportNote) {
    this.counts.left_out += 1;
    if (this.notes.length < MAX_NOTES) this.notes.push(note);
  }

  /** Its row is only a record that it was there: `source.what` names it. */
  private async leaveOut(position: number, note: ImportNote): Promise<void> {
    this.note(note);
    await db()
      .insertInto("import_items")
      .values({ import_id: this.importId, position, uid: `left-out:${position}`, occurred_on: note.occurred_on, media: json([]), source: json({ what: note.what }), status: "skipped", reason: note.why })
      .execute();
  }

  async flush(): Promise<void> {
    const batch = this.waiting;
    this.waiting = [];
    this.waitingBytes = 0;
    if (batch.length === 0) return;
    const here = await db().selectFrom("entries").select("client_uid").where("client_uid", "in", batch.map(({ entry }) => entry.uid)).execute();
    const known = new Set(here.map((entry) => entry.client_uid));

    await db()
      .insertInto("import_items")
      .values(
        batch.map(({ position, entry }) => {
          const extras: ImportExtras = { place: entry.place, tags: entry.tags, starred: entry.starred, left_out: entry.leftOut.map((one) => one.name) };
          return {
            import_id: this.importId,
            position,
            uid: entry.uid,
            occurred_on: entry.occurredOn,
            occurred_at: entry.occurredAt,
            body: entry.body,
            media: json(entry.media),
            source: json({ ...entry.source, _import: extras }),
            ...(known.has(entry.uid) ? { status: "skipped" as const, reason: ALREADY_HERE } : {}),
          };
        }),
      )
      .execute();

    for (const { entry } of batch) {
      if (known.has(entry.uid)) {
        this.counts.already_here += 1;
        continue;
      }
      this.counts.entries += 1;
      const { photos, recordings, films } = kinds(entry.media);
      this.counts.photos += photos;
      this.counts.recordings += recordings;
      this.counts.films += films;
      for (const one of entry.media) this.counts.file_bytes += one.byteSize;
      this.counts.needed_bytes += bytesNeeded(entry.media);
      for (const one of entry.leftOut) this.note({ occurred_on: entry.occurredOn, what: labelOf(entry.body), why: `${one.name}: ${one.why}` });
    }
  }

  async result(): Promise<ImportFound> {
    const pending = db().selectFrom("import_items").where("import_id", "=", this.importId).where("status", "=", "pending");
    const span = await pending.select([sql<string | null>`min(occurred_on)`.as("first"), sql<string | null>`max(occurred_on)`.as("last")]).executeTakeFirstOrThrow();
    return { ...this.counts, first_on: span.first, last_on: span.last, notes: this.notes, samples: await this.samples(), room_bytes: await roomBytes() };
  }

  /** The first, the middle and the last with any words, by the day they are about. */
  private async samples(): Promise<ImportFound["samples"]> {
    const written = db().selectFrom("import_items").where("import_id", "=", this.importId).where("status", "=", "pending").where("body", "<>", "");
    const total = Number((await written.select((eb) => eb.fn.countAll<string>().as("count")).executeTakeFirstOrThrow()).count);
    const samples: ImportFound["samples"] = [];
    for (const offset of new Set(total === 0 ? [] : [0, Math.floor((total - 1) / 2), total - 1])) {
      const item = await written.select(["occurred_on", "body", "media"]).orderBy("occurred_on").orderBy("position").offset(offset).limit(1).executeTakeFirstOrThrow();
      samples.push({ occurred_on: item.occurred_on!, text: truncateWords(item.body!, SAMPLE_LENGTH).toWellFormed(), ...kinds(item.media as ParsedMedia[]) });
    }
    return samples;
  }
}

export const ALREADY_HERE = "It is already in your journal";

function kinds(media: ParsedMedia[]) {
  const count = (kind: ParsedMedia["kind"]) => media.filter((one) => one.kind === kind).length;
  return { photos: count("image"), recordings: count("audio"), films: count("video") };
}
