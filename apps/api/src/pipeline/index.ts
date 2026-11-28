import type { PassName, RunTrigger } from "@second-self/shared";
import { AiError, TransientError } from "../ai";
import { db } from "../db";
import type { AssetRow, TranscriptRow } from "../db/schema";
import { entryAssets, refreshPreview, setStatus } from "../domain/entries";
import { fetchRulebook, rulebookLabel } from "../domain/rulebooks";
import { currentTranscript } from "../domain/transcripts";
import { connect } from "./connect";
import { isInputFailure, normalize } from "./normalize";
import type { PassContext } from "./pass";
import type { JobHandler, JobMeta, JobQueue } from "./queue";
import { segment } from "./segment";

// The ingestion pipeline. The spec has seven passes per entry; phase 1 runs the
// three that capture needs. Each pass saves its full input, output and rule
// version as a pipeline run.
//
//   1 normalize  transcribe audio and video, read handwriting, keep typed text
//   2 segment    split the transcript into moments
//   5 connect    store an embedding for each moment (links arrive in phase 2)
//
// Later phases add: 3 extract, 4 resolve, 6 reflect, 7 propose.
//
// Every pass runs as its own job, so each can retry alone. An entry's jobs form
// a chain: normalize for each input in order, then segment for each input, then
// connect, which also settles the entry's status. Each job does only the work
// that is missing (unless a pass is forced for a re-run) and queues the next.

export const QUEUES = {
  normalize: "pipeline.normalize",
  segment: "pipeline.segment",
  connect: "pipeline.connect",
} as const;

export interface ProcessOptions {
  trigger?: RunTrigger;
  /** Passes to run again even though their work exists. */
  force?: PassName[];
  /** Rulebook versions to use instead of the active ones. */
  versions?: Partial<Record<PassName, number>>;
}

/** What travels from job to job along one entry's chain. */
interface ChainJob {
  entryId: number;
  /** The entry's inputs, in order, as they stood when the chain began. */
  assetIds: number[];
  /** Which input this job is for (normalize and segment). */
  index: number;
  /** Reasons inputs could not be read, gathered along the way. */
  failures: string[];
  trigger: RunTrigger;
  force: PassName[];
  versions: Partial<Record<PassName, number>>;
}

let queue: JobQueue | null = null;

export function setQueue(next: JobQueue | null): void {
  queue = next;
}

export function getQueue(): JobQueue {
  if (!queue) throw new Error("The job queue has not been set up");
  return queue;
}

/** Queues the passes for one entry. The entry is already safely stored when this is called. */
export async function enqueueProcessing(entryId: number, options: ProcessOptions = {}): Promise<void> {
  const assets = await entryAssets(entryId);
  const job: ChainJob = {
    entryId,
    assetIds: assets.map((asset) => asset.id),
    index: 0,
    failures: [],
    trigger: options.trigger ?? "upload",
    force: options.force ?? [],
    versions: options.versions ?? {},
  };
  await getQueue().send(job.assetIds.length > 0 ? QUEUES.normalize : QUEUES.connect, job);
}

/** The handlers a worker runs, one per pass. */
export function pipelineHandlers(): Record<string, JobHandler> {
  return {
    [QUEUES.normalize]: guarded(normalizeJob),
    [QUEUES.segment]: guarded(segmentJob),
    [QUEUES.connect]: guarded(connectJob),
  };
}

const contextOf = (job: ChainJob): PassContext => ({ trigger: job.trigger, versions: job.versions });

async function normalizeJob(job: ChainJob): Promise<void> {
  if (job.index === 0) await setStatus(job.entryId, "processing");

  const asset = await db().selectFrom("assets").selectAll().where("id", "=", job.assetIds[job.index]!).executeTakeFirst();
  if (asset && (await needsNormalize(asset, job.force))) {
    try {
      await normalize(asset, contextOf(job));
    } catch (error) {
      // This input could not be read. The others still can; the entry reports it at the end.
      if (!isInputFailure(error)) throw error;
      job.failures.push((error as Error).message);
    }
  }

  const next = job.index + 1;
  if (next < job.assetIds.length) await getQueue().send(QUEUES.normalize, { ...job, index: next });
  else await getQueue().send(QUEUES.segment, { ...job, index: 0 });
}

async function segmentJob(job: ChainJob): Promise<void> {
  const transcript = await currentTranscript(job.assetIds[job.index]!);
  if (transcript && (await needsSegment(transcript, job))) await segment(transcript, contextOf(job));

  const next = job.index + 1;
  if (next < job.assetIds.length) await getQueue().send(QUEUES.segment, { ...job, index: next });
  else await getQueue().send(QUEUES.connect, job);
}

async function connectJob(job: ChainJob): Promise<void> {
  try {
    await connect(job.entryId, contextOf(job));
  } catch (error) {
    // Embeddings only sharpen search. Their failure does not fail the entry.
    if (error instanceof TransientError || !(error instanceof AiError)) throw error;
    console.warn(`connect pass failed for entry ${job.entryId}: ${error.constructor.name}`);
  }

  // The chain has settled: say how the entry reads now, and whether it all worked.
  await refreshPreview(job.entryId);
  await setStatus(job.entryId, job.failures.length > 0 ? "failed" : "ready", job.failures[0] ?? null);
}

/**
 * What happens when a job fails. A provider outage is retried by the queue with
 * a growing delay, and only when the retries run out is the entry marked
 * failed. Anything else is a bug: the entry is marked so you can retry it
 * yourself, and the job is not run again. The entry itself is never lost.
 */
function guarded(handler: (job: ChainJob) => Promise<void>): JobHandler {
  return async (payload: ChainJob, meta: JobMeta) => {
    try {
      await handler(payload);
    } catch (error) {
      if (error instanceof TransientError) {
        if (!meta.lastAttempt) throw error;
        await setStatus(payload.entryId, "failed", error.message).catch(() => undefined);
        return;
      }
      console.error(`pipeline job failed for entry ${payload.entryId}: ${(error as Error).constructor.name}`);
      await setStatus(payload.entryId, "failed", "Processing stopped unexpectedly. Try again.").catch(() => undefined);
    }
  };
}

/** A forced re-run never buries your own correction under a new machine reading. */
async function needsNormalize(asset: AssetRow, force: PassName[]): Promise<boolean> {
  const current = await currentTranscript(asset.id);
  if (!current) return true;
  return force.includes("normalize") && current.source !== "user";
}

async function needsSegment(transcript: TranscriptRow, job: ChainJob): Promise<boolean> {
  if (job.force.includes("segment") || job.force.includes("normalize")) return true;

  const label = rulebookLabel(await fetchRulebook("segment", job.versions.segment));
  const done = await db()
    .selectFrom("moments")
    .innerJoin("pipeline_runs", "pipeline_runs.id", "moments.pipeline_run_id")
    .select("moments.id")
    .where("moments.transcript_id", "=", transcript.id)
    .where("moments.active", "=", true)
    .where("pipeline_runs.rule_version", "=", label)
    .executeTakeFirst();
  return !done;
}
