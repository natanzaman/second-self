import type { SearchResponse, Status } from "@second-self/shared";
import { ZipArchive } from "archiver";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import path from "node:path";
import type { Readable } from "node:stream";
import { ai } from "../../ai";
import { db } from "../../db";
import { entityCounts } from "../../domain/entities";
import { currentText, entryAssets } from "../../domain/entries";
import { memoryCount } from "../../domain/memories";
import { pendingCount } from "../../domain/suggestions";
import { entryBase, inputSummary, moment, pipelineRun, transcript } from "../../domain/present";
import { search } from "../../domain/search";
import { monthSpendUsd, monthlyLimitUsd } from "../../pipeline/budget";
import { storage } from "../../storage";

const isDate = (value: string | undefined): value is string => !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * Export means everything. Beyond the entries: what extraction found (entities,
 * each mention with its quote, the other items, the links between entities),
 * every suggestion with what was decided, and the tasks, schedule items,
 * reminders and goals that came of them. Rows are written as stored, including
 * the superseded and merged ones, since nothing is ever deleted.
 */
async function exportEverythingElse(): Promise<Record<string, unknown>> {
  const all = async (table: "mentions" | "extracted_items" | "links" | "suggestions" | "tasks" | "events" | "reminders" | "core_memories" | "evidence" | "level_changes") =>
    db().selectFrom(table).selectAll().orderBy("id").execute();
  // The embedding is a derived number list that can be rebuilt; the rest of each entity is kept.
  const entities = await db()
    .selectFrom("entities")
    .select(["id", "kind", "name", "aliases", "relation", "summary", "summary_rule_version", "first_seen_on", "last_seen_on", "mention_count", "entry_count", "merged_into_id", "archived_at", "user_edited_at", "created_at", "updated_at"])
    .orderBy("id")
    .execute();
  return {
    entities,
    mentions: await all("mentions"),
    extracted_items: await all("extracted_items"),
    links: await all("links"),
    suggestions: await all("suggestions"),
    tasks: await all("tasks"),
    events: await all("events"),
    reminders: await all("reminders"),
    core_memories: await all("core_memories"),
    evidence: await all("evidence"),
    level_changes: await all("level_changes"),
  };
}

export function journalRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { q?: string; from?: string; to?: string; kind?: string } }>("/api/search", async (request): Promise<SearchResponse> => {
    const { q, from, to, kind } = request.query;
    return search(q, { from: isDate(from) ? from : null, to: isDate(to) ? to : null, kind: kind || null });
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
    };
  });

  // One click, everything you have ever put in: each original file, every
  // version of every transcript, and the derived records, as a zip that is
  // streamed rather than built in memory.
  app.get("/api/export", async (_request, reply) => {
    const archive = new ZipArchive({ zlib: { level: 6 } });
    const stamp = new Date().toISOString().slice(0, 10);
    reply.header("Content-Type", "application/zip").header("Content-Disposition", `attachment; filename="second-self-export-${stamp}.zip"`);

    // One file at a time: each is read from storage only when the zip is ready for it.
    const add = (source: Readable | string, name: string, store = false) =>
      new Promise<void>((resolve, reject) => {
        const done = (entry: { name: string }) => {
          if (entry.name !== name) return;
          archive.off("entry", done);
          resolve();
        };
        archive.on("entry", done);
        archive.once("error", reject);
        archive.append(source, { name, store });
      });

    const build = async () => {
      const manifest: unknown[] = [];
      const entries = await db().selectFrom("entries").selectAll().orderBy("occurred_on").orderBy("id").execute();

      for (const entry of entries) {
        const folder = `entries/${entry.occurred_on}-entry-${entry.id}`;
        const text = await currentText(entry.id);
        if (text) await add(text, `${folder}/transcript.txt`);

        const assets = await entryAssets(entry.id);
        const files = assets.length ? await db().selectFrom("files").selectAll().where("asset_id", "in", assets.map((asset) => asset.id)).execute() : [];
        const inputs = [];
        for (const asset of assets) {
          const name = `${String(asset.position + 1).padStart(2, "0")}-${asset.kind}`;
          const original = files.find((file) => file.asset_id === asset.id && file.role === "original");
          if (asset.kind === "text") await add(asset.body ?? "", `${folder}/${name}.txt`);
          else if (original) await add(await storage().read(original.key), `${folder}/${name}${path.extname(original.filename) || ".bin"}`, true);

          const versions = await db().selectFrom("transcripts").selectAll().where("asset_id", "=", asset.id).orderBy("version").execute();
          const { media_url: _media, playback_url: _playback, ...summary } = inputSummary(asset, files);
          inputs.push({ ...summary, transcripts: versions.map((row) => ({ ...transcript(row), segments: row.segments, uncertain: row.uncertain })) });
        }

        const moments = await db().selectFrom("moments").selectAll().where("entry_id", "=", entry.id).orderBy("asset_id").orderBy("active").orderBy("position").execute();
        const runs = await db().selectFrom("pipeline_runs").selectAll().where("entry_id", "=", entry.id).orderBy("id").execute();
        manifest.push({
          ...entryBase(entry),
          folder,
          inputs,
          moments: moments.map((row) => ({ ...moment(row), active: row.active, input_id: row.asset_id })),
          pipeline_runs: runs.map(pipelineRun),
        });
      }

      const rulebooks = await db().selectFrom("rulebooks").select(["pass", "version", "instructions", "params", "notes", "active"]).orderBy("pass").orderBy("version").execute();
      await add(JSON.stringify({ exported_at: new Date().toISOString(), entries: manifest, rulebooks, ...(await exportEverythingElse()) }, null, 2), "journal.json");
      await archive.finalize();
    };

    build().catch((error) => {
      console.error(`export failed: ${(error as Error).constructor.name}`);
      archive.destroy(error as Error);
    });
    return reply.send(archive);
  });
}
