import type { Entry, EntryInput, InputKind, InputRole, InputStatus, ImportedFrom, Moment, PipelineRun, RunStatus, RunTrigger, Transcript, TranscriptSource, EntryKind, EntryOrigin, EntryStatus } from "@second-self/shared";
import { sql } from "kysely";
import { db, type Db } from "../db";
import type { AssetRow, EntryRow, FileRow, MomentRow, PipelineRunRow, TranscriptRow } from "../db/schema";
import { itemsForMoments, mentionsForMoments } from "./entities";
import { memoriesForMoments } from "./memories";
import { pendingByEntry } from "./suggestions";
import { uncertainPending } from "./transcripts";

// The JSON the API returns, built to the shared contract.

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

type EntryBase = Omit<Entry, "moment_count" | "uncertain_count" | "labels" | "inputs">;

export function entryBase(entry: EntryRow): EntryBase {
  return {
    id: entry.id,
    kind: entry.kind as EntryKind,
    origin: entry.origin as EntryOrigin,
    occurred_on: entry.occurred_on,
    occurred_at: iso(entry.occurred_at),
    uploaded_at: entry.created_at.toISOString(),
    status: entry.status as EntryStatus,
    status_detail: entry.status_detail,
    preview: entry.preview,
    archived: entry.archived_at !== null,
    processed_at: iso(entry.processed_at),
    ai: entry.ai_mode,
  };
}

export function inputSummary(asset: AssetRow, files: FileRow[]): EntryInput {
  const summary: EntryInput = {
    id: asset.id,
    kind: asset.kind as InputKind,
    role: asset.role as InputRole,
    position: asset.position,
    status: asset.status as InputStatus,
    status_detail: asset.status_detail,
    duration_ms: asset.duration_ms,
    captured_at: iso(asset.captured_at),
    added_at: asset.created_at.toISOString(),
  };
  const original = files.find((file) => file.asset_id === asset.id && file.role === "original");
  if (original) {
    summary.media_url = `/api/inputs/${asset.id}/media`;
    summary.filename = original.filename;
    summary.content_type = original.content_type ?? undefined;
    summary.byte_size = original.byte_size;
    const track = files.some((file) => file.asset_id === asset.id && file.role === "audio_track");
    if (asset.kind === "audio" && track) summary.playback_url = `/api/inputs/${asset.id}/media?track=audio`;
  }
  return summary;
}

export function transcript(row: TranscriptRow, versions?: number): Transcript {
  const result: Transcript = {
    id: row.id,
    version: row.version,
    source: row.source as TranscriptSource,
    text: row.text,
    uncertain: uncertainPending(row) ? row.uncertain : [],
    language: row.language,
    timed: row.segments.some((segment) => segment.start_ms !== undefined && segment.start_ms !== null),
    created_at: row.created_at.toISOString(),
    current: row.current,
  };
  if (versions !== undefined) result.versions = versions;
  return result;
}

/** The columns a moment is shown from: not its embedding or its search words, which are bigger than its text. */
const MOMENT_FIELDS = ["id", "asset_id", "position", "start_char", "end_char", "start_ms", "end_ms", "text", "label"] as const satisfies readonly (keyof MomentRow)[];

export function moment(row: Pick<MomentRow, Exclude<(typeof MOMENT_FIELDS)[number], "asset_id">>): Moment {
  return {
    id: row.id,
    position: row.position,
    start_char: row.start_char,
    end_char: row.end_char,
    start_ms: row.start_ms,
    end_ms: row.end_ms,
    text: row.text,
    label: row.label,
  };
}

export function pipelineRun(run: PipelineRunRow): PipelineRun {
  return {
    id: run.id,
    asset_id: run.asset_id,
    pass: run.pass,
    rule_version: run.rule_version,
    trigger: run.trigger as RunTrigger,
    status: run.status as RunStatus,
    provider: run.provider,
    model: run.model,
    input: run.input,
    output: run.output,
    usage: run.usage,
    cost_usd: run.cost_usd === null ? null : Number(run.cost_usd),
    error: run.error,
    started_at: iso(run.started_at),
    finished_at: iso(run.finished_at),
    duration_ms: run.duration_ms,
  };
}

async function assetsAndFiles(entryIds: number[], conn: Db): Promise<{ assets: AssetRow[]; files: FileRow[] }> {
  if (entryIds.length === 0) return { assets: [], files: [] };
  const assets = await conn.selectFrom("assets").selectAll().where("entry_id", "in", entryIds).orderBy("position").orderBy("id").execute();
  const files = assets.length ? await conn.selectFrom("files").selectAll().where("asset_id", "in", assets.map((asset) => asset.id)).execute() : [];
  return { assets, files };
}

/** Entries for a list: no transcripts or moments, just enough to show the timeline. */
export async function entrySummaries(entries: EntryRow[], conn: Db = db()): Promise<Entry[]> {
  const ids = entries.map((entry) => entry.id);
  if (ids.length === 0) return [];

  const { assets, files } = await assetsAndFiles(ids, conn);
  const counts = await conn
    .selectFrom("moments")
    .select(["entry_id", (eb) => eb.fn.countAll<string>().as("count")])
    .where("entry_id", "in", ids)
    .where("active", "=", true)
    .groupBy("entry_id")
    .execute();
  const uncertain = await conn
    .selectFrom("transcripts")
    .select(["entry_id", sql<string>`sum(jsonb_array_length(uncertain))`.as("count")])
    .where("entry_id", "in", ids)
    .where("current", "=", true)
    .where("uncertain_reviewed_at", "is", null)
    .groupBy("entry_id")
    .execute();
  const labels = await conn
    .selectFrom("moments")
    .select(["entry_id", "label"])
    .where("entry_id", "in", ids)
    .where("active", "=", true)
    .where("label", "is not", null)
    .orderBy("asset_id")
    .orderBy("position")
    .execute();

  // One grouped query for the whole page, however many suggestions there are.
  const pending = await pendingByEntry(ids, conn);

  return entries.map((entry) => ({
    ...entryBase(entry),
    moment_count: Number(counts.find((row) => row.entry_id === entry.id)?.count ?? 0),
    uncertain_count: Number(uncertain.find((row) => row.entry_id === entry.id)?.count ?? 0),
    pending_suggestions: pending.get(entry.id) ?? 0,
    labels: labels.filter((row) => row.entry_id === entry.id).slice(0, 6).map((row) => row.label!),
    inputs: assets.filter((asset) => asset.entry_id === entry.id).map((asset) => inputSummary(asset, files)),
  }));
}

const words = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : []);

/** The export an entry was brought in from, with what the save step noted of it; null for every other entry. */
async function importedFrom(entryId: number, conn: Db): Promise<ImportedFrom | null> {
  const item = await conn
    .selectFrom("import_items")
    .innerJoin("imports", "imports.id", "import_items.import_id")
    // The record can be megabytes; only the note in it is read.
    .select(["imports.id", "imports.source", sql<unknown>`import_items.source -> '_import'`.as("noted")])
    .where("import_items.entry_id", "=", entryId)
    // A later export that held it again may point at it too: the one that made it comes first.
    .orderBy("import_items.id")
    .executeTakeFirst();
  if (!item?.source) return null;
  const noted = (item.noted ?? {}) as Partial<Record<keyof ImportedFrom, unknown>>;
  return {
    import_id: item.id,
    source: item.source,
    place: typeof noted.place === "string" && noted.place ? noted.place : null,
    tags: words(noted.tags),
    starred: noted.starred === true,
    left_out: words(noted.left_out),
  };
}

/** One entry in full: each input with its current transcript and its moments. */
export async function entryDetail(entry: EntryRow, conn: Db = db()): Promise<Entry> {
  const { assets, files } = await assetsAndFiles([entry.id], conn);
  // Only the current version's text is read; the earlier ones are counted.
  const current = await conn.selectFrom("transcripts").selectAll().where("entry_id", "=", entry.id).where("current", "=", true).execute();
  const versions = await conn
    .selectFrom("transcripts")
    .select(["asset_id", (eb) => eb.fn.countAll<string>().as("count")])
    .where("entry_id", "=", entry.id)
    .groupBy("asset_id")
    .execute();
  const moments = await conn.selectFrom("moments").select(MOMENT_FIELDS).where("entry_id", "=", entry.id).where("active", "=", true).orderBy("position").execute();

  // What extraction found in each moment: who and what is mentioned, and what else it holds.
  const momentIds = moments.map((row) => row.id);
  const mentions = await mentionsForMoments(momentIds, conn);
  const items = await itemsForMoments(momentIds, conn);
  // Which core memories each moment backs. Only here: a list never asks.
  const memories = await memoriesForMoments(momentIds, conn);
  const pending = await pendingByEntry([entry.id], conn);

  return {
    ...entryBase(entry),
    imported_from: await importedFrom(entry.id, conn),
    uncertain_count: current.reduce((sum, row) => sum + (uncertainPending(row) ? row.uncertain.length : 0), 0),
    moment_count: moments.length,
    pending_suggestions: pending.get(entry.id) ?? 0,
    inputs: assets.map((asset) => {
      const own = current.find((row) => row.asset_id === asset.id);
      return {
        ...inputSummary(asset, files),
        transcript: own ? transcript(own, Number(versions.find((row) => row.asset_id === asset.id)?.count ?? 0)) : null,
        moments: moments
          .filter((row) => row.asset_id === asset.id)
          .map((row) => ({ ...moment(row), mentions: mentions.get(row.id) ?? [], items: items.get(row.id) ?? [], memories: memories.get(row.id) ?? [] })),
      };
    }),
  };
}
