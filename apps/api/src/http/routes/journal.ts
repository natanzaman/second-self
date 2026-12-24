import { backupStatus } from "../../backup";
import type { SearchResponse, Status } from "@second-self/shared";
import { ZipArchive } from "archiver";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import path from "node:path";
import { Readable } from "node:stream";
import { ai } from "../../ai";
import { type Db, db } from "../../db";
import type { EntryRow } from "../../db/schema";
import { entityCounts } from "../../domain/entities";
import { currentText, entryAssets } from "../../domain/entries";
import { memoryCount } from "../../domain/memories";
import { pendingCount } from "../../domain/suggestions";
import { entryBase, inputSummary, moment, pipelineRun, transcript } from "../../domain/present";
import { search } from "../../domain/search";
import { monthSpendUsd, monthlyLimitUsd } from "../../pipeline/budget";
import { storage } from "../../storage";
import { isDate } from "../../domain/time";
import { invalid } from "../../errors";


/** How many rows the export reads at a time. Tests shrink it to see the paging work. */
export const exportPaging = { size: 200 };

/** The tables exported whole, beyond the entries: each read a page at a time, in id order. */
const TABLES = ["entities", "mentions", "extracted_items", "links", "suggestions", "tasks", "events", "reminders", "core_memories", "evidence", "level_changes", "track_groups", "tracks", "track_days", "undone_matches", "letters", "chapters", "decisions", "imports", "import_items"] as const;
type ExportedTable = (typeof TABLES)[number];

/**
 * One page of a table, after the row with id `after`. The embedding is a
 * derived number list that can be rebuilt, so entities leave it out; every
 * other row is written as stored, including the superseded and merged ones,
 * since nothing is ever deleted.
 */
async function tablePage(conn: Db, table: ExportedTable, after: number, limit: number): Promise<{ id: number }[]> {
  if (table === "entities") {
    return conn
      .selectFrom("entities")
      .select(["id", "kind", "name", "aliases", "relation", "summary", "summary_rule_version", "first_seen_on", "last_seen_on", "mention_count", "entry_count", "merged_into_id", "archived_at", "user_edited_at", "created_at", "updated_at"])
      .where("id", ">", after)
      .orderBy("id")
      .limit(limit)
      .execute();
  }
  return conn.selectFrom(table).selectAll().where("id", ">", after).orderBy("id").limit(limit).execute();
}

/** Every row of a query that is read a page at a time, the next page starting after the last row seen. */
async function* paged<T>(page: (last: T | null, limit: number) => Promise<T[]>): AsyncGenerator<T> {
  let last: T | null = null;
  for (;;) {
    const size = exportPaging.size;
    const rows = await page(last, size);
    yield* rows;
    if (rows.length < size) return;
    last = rows.at(-1)!;
  }
}

/** The entries in the order of the days they are about. */
const entries = (conn: Db) =>
  paged<EntryRow>((last, limit) => {
    let scope = conn.selectFrom("entries").selectAll();
    if (last) scope = scope.where(sql<boolean>`(occurred_on, id) > (${last.occurred_on}::date, ${last.id})`);
    return scope.orderBy("occurred_on").orderBy("id").limit(limit).execute();
  });

const folderOf = (entry: EntryRow) => `entries/${entry.occurred_on}-entry-${entry.id}`;

/** A JSON array written out row by row. */
async function* jsonArray<T>(rows: AsyncIterable<T>, shape: (row: T) => unknown = (row) => row): AsyncGenerator<string> {
  let first = true;
  for await (const row of rows) {
    yield `${first ? "\n" : ",\n"}${JSON.stringify(shape(row))}`;
    first = false;
  }
}

/**
 * journal.json, streamed so its size never sits in memory: the small record
 * of each entry (pointing at its folder's entry.json), the rulebooks, and
 * everything extraction found (entities, each mention with its quote, the
 * other items, the links between entities), every suggestion with what was
 * decided, and the tasks, schedule items, reminders, goals and core memories
 * that came of them, and the exports brought in with their own record of each
 * entry.
 */
async function* journalJson(conn: Db, exportedAt: string): AsyncGenerator<string> {
  yield `{"exported_at": ${JSON.stringify(exportedAt)},\n"entries": [`;
  yield* jsonArray(entries(conn), (entry) => ({ ...entryBase(entry), folder: folderOf(entry), details: `${folderOf(entry)}/entry.json` }));
  const rulebooks = await conn.selectFrom("rulebooks").select(["pass", "version", "instructions", "params", "notes", "active"]).orderBy("pass").orderBy("version").execute();
  yield `],\n"rulebooks": ${JSON.stringify(rulebooks)}`;
  for (const table of TABLES) {
    yield `,\n${JSON.stringify(table)}: [`;
    yield* jsonArray(paged<{ id: number }>((last, limit) => tablePage(conn, table, last?.id ?? 0, limit)));
    yield "]";
  }
  yield "\n}\n";
}

/** One entry's details: its inputs with every transcript version, its moments, and every pipeline run with its full input and output. */
async function entryDetails(conn: Db, entry: EntryRow, inputs: unknown[]): Promise<string> {
  const moments = await conn.selectFrom("moments").selectAll().where("entry_id", "=", entry.id).orderBy("asset_id").orderBy("active").orderBy("position").execute();
  const runs = await conn.selectFrom("pipeline_runs").selectAll().where("entry_id", "=", entry.id).orderBy("id").execute();
  return JSON.stringify(
    {
      ...entryBase(entry),
      folder: folderOf(entry),
      inputs,
      moments: moments.map((row) => ({ ...moment(row), active: row.active, input_id: row.asset_id })),
      pipeline_runs: runs.map(pipelineRun),
    },
    null,
    2,
  );
}

export function journalRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { q?: string; from?: string; to?: string; kind?: string; entity?: string } }>("/api/search", async (request): Promise<SearchResponse> => {
    const { q, from, to, kind, entity } = request.query;
    if (from && !isDate(from)) throw invalid("The first day is not a date. Write it like 2026-11-30.");
    if (to && !isDate(to)) throw invalid("The last day is not a date. Write it like 2026-11-30.");
    if (entity && !/^\d{1,15}$/.test(entity)) throw invalid("That person or thing is not in your journal.");
    return search(q, { from: from || null, to: to || null, kind: kind || null, entity: entity ? Number(entity) : null });
  });

  // What the settings screen needs: which models answer for each capability,
  // where media is stored, and how much is in the journal.
  app.get("/api/status", async (): Promise<Status> => {
    const count = async (where: ReturnType<typeof sql<boolean>>) =>
      Number((await sql<{ count: string }>`SELECT count(*) AS count FROM entries WHERE ${where}`.execute(db())).rows[0]!.count);
    const moments = await sql<{ count: string }>`SELECT count(*) AS count FROM moments WHERE active`.execute(db());
    const spend = await sql<{ total: string | null }>`SELECT sum(cost_usd) AS total FROM pipeline_runs`.execute(db());
    const rulebooks = await db().selectFrom("rulebooks").select(["pass", "version", "notes"]).where("active", "=", true).orderBy("pass").execute();
    const known = await entityCounts();
    const openTasks = await db().selectFrom("tasks").select((eb) => eb.fn.countAll<string>().as("count")).where("status", "=", "open").executeTakeFirstOrThrow();
    // Only the passes given a language model other than the main one; absent when there are none.
    const byPass = ai.llmByPass();

    return {
      models: ai.configuration(),
      ...(Object.keys(byPass).length > 0 ? { llm_by_pass: byPass } : {}),
      storage: storage().name,
      rulebooks,
      counts: {
        entries: await count(sql`archived_at IS NULL`),
        archived: await count(sql`archived_at IS NOT NULL`),
        moments: Number(moments.rows[0]!.count),
        waiting: await count(sql`status IN ('saved', 'processing')`),
        failed: await count(sql`archived_at IS NULL AND status = 'failed'`),
        people: known.people,
        interests: known.interests,
        inbox: await pendingCount(),
        open_tasks: Number(openTasks.count),
        core_memories: await memoryCount(),
      },
      spend_usd: Math.round(Number(spend.rows[0]!.total ?? 0) * 1e4) / 1e4,
      spend_month_usd: Math.round((await monthSpendUsd()) * 1e4) / 1e4,
      monthly_limit_usd: monthlyLimitUsd(),
      backup: await backupStatus(),
    };
  });

  // One click, everything you have ever put in: each original file, every
  // version of every transcript, and the derived records, as a zip that is
  // streamed rather than built in memory. Each entry's folder holds its files
  // and entry.json (inputs, transcripts, moments, pipeline runs); journal.json
  // holds the entries' small records and every other table.
  app.get("/api/export", async (_request, reply) => {
    const archive = new ZipArchive({ zlib: { level: 6 } });
    const stamp = new Date().toISOString().slice(0, 10);
    reply.header("Content-Type", "application/zip").header("Content-Disposition", `attachment; filename="second-self-export-${stamp}.zip"`);

    // One file at a time: each is read from storage only when the zip is ready for it.
    // One listener of each kind serves every file, so none pile up on the zip.
    let waiting: { name: string; resolve: () => void; reject: (error: Error) => void } | null = null;
    let failed: Error | null = null;
    archive.on("entry", (entry: { name: string }) => {
      if (!waiting || entry.name !== waiting.name) return;
      const { resolve } = waiting;
      waiting = null;
      resolve();
    });
    const stop = (error: Error) => {
      failed ??= error;
      const pending = waiting;
      waiting = null;
      pending?.reject(failed);
    };
    archive.on("error", stop);
    // Closed before the end (the download was cancelled): stop reading, so the transaction ends.
    archive.on("close", () => stop(new Error("The export was closed before it finished")));
    const add = (source: Readable | string, name: string, store = false) =>
      new Promise<void>((resolve, reject) => {
        if (failed) return reject(failed);
        waiting = { name, resolve, reject };
        archive.append(source, { name, store });
      });

    // One entry at a time, so memory stays bounded however large the journal grows: its
    // files, then its details as entries/<folder>/entry.json. journal.json comes last, streamed.
    // Every read is in one read-only, repeatable-read transaction, so all the pages see
    // the journal as it was when the export began, whatever changes meanwhile.
    const build = async (conn: Db) => {
      for await (const entry of entries(conn)) {
        const folder = folderOf(entry);
        const text = await currentText(entry.id, conn);
        if (text) await add(text, `${folder}/transcript.txt`);

        const assets = await entryAssets(entry.id, conn);
        const files = assets.length ? await conn.selectFrom("files").selectAll().where("asset_id", "in", assets.map((asset) => asset.id)).execute() : [];
        const inputs = [];
        for (const asset of assets) {
          const name = `${String(asset.position + 1).padStart(2, "0")}-${asset.kind}`;
          const original = files.find((file) => file.asset_id === asset.id && file.role === "original");
          if (asset.kind === "text") await add(asset.body ?? "", `${folder}/${name}.txt`);
          else if (original) await add(await storage().read(original.key), `${folder}/${name}${path.extname(original.filename) || ".bin"}`, true);

          const versions = await conn.selectFrom("transcripts").selectAll().where("asset_id", "=", asset.id).orderBy("version").execute();
          const { media_url: _media, playback_url: _playback, ...summary } = inputSummary(asset, files);
          inputs.push({ ...summary, transcripts: versions.map((row) => ({ ...transcript(row), segments: row.segments, uncertain: row.uncertain })) });
        }
        await add(await entryDetails(conn, entry, inputs), `${folder}/entry.json`);
      }

      await add(Readable.from(journalJson(conn, new Date().toISOString())), "journal.json");
      await archive.finalize();
    };

    db()
      .transaction()
      .setIsolationLevel("repeatable read")
      .setAccessMode("read only")
      .execute(build)
      .catch((error) => {
        console.error(`export failed: ${(error as Error).constructor.name}`);
        archive.destroy(error as Error);
      });
    return reply.send(archive);
  });
}
