import type { PassName, RunTrigger } from "@second-self/shared";
import { TransientError } from "../ai";
import { db } from "../db";
import type { AssetRow, TranscriptRow } from "../db/schema";
import { entryAssets, refreshPreview, setStatus } from "../domain/entries";
import { BudgetReached, budgetStop } from "./budget";
import { LockLost, advanceChain, chainState, startChain, withEntryLock } from "./chain";
import { fetchRulebook, rulebookLabel } from "../domain/rulebooks";
import { currentTranscript } from "../domain/transcripts";
import { connect, link, summarise } from "./connect";
import { extract } from "./extract";
import { isInputFailure, normalize } from "./normalize";
import type { PassContext } from "./pass";
import { propose } from "./propose";
import type { JobHandler, JobMeta, JobQueue } from "./queue";
import { resolve } from "./resolve";
import { segment } from "./segment";

// The ingestion pipeline. The spec has seven passes per entry; six run today.
// Each pass saves its full input, output and rule version as a pipeline run.
//
//   1 normalize  transcribe audio and video, read handwriting, keep typed text
//   2 segment    split the transcript into moments
//   3 extract    pull out who and what each moment mentions, and what it holds
//   4 resolve    match each mention to a known person or thing, or ask you
//   5 connect    embed each moment, link what is mentioned together, keep sheets current
//   7 propose    turn intentions into suggestions; notice what got done
//
// Pass 6, reflect, arrives with the memory core in phase 3.
//
// Every pass runs as its own job, so each can retry alone. An entry's jobs form
// a chain: normalize for each input in order, then segment for each input, then
// extract, resolve, connect and propose for the entry, the last of which also
// settles the entry's status. Each job does only the work that is missing
// (unless a pass is forced for a re-run) and queues the next.
//
// Only one chain works on an entry at a time, and the newest request wins: a
// job of a chain that has been replaced stops at its next step, and each job
// holds the entry's lock while it works (see ./chain.ts).
//
// An entry is captured once its inputs are read and split into moments. The
// passes after that only add to it: if one of them fails, the run says so and
// the entry is still ready, with nothing lost.

export const QUEUES = {
  normalize: "pipeline.normalize",
  segment: "pipeline.segment",
  extract: "pipeline.extract",
  resolve: "pipeline.resolve",
  connect: "pipeline.connect",
  propose: "pipeline.propose",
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
  /** The chain this job belongs to; it stops once the entry has a newer one. */
  chain?: string;
  /** The entry's inputs, in order, as they stood when the chain began. */
  assetIds: number[];
  /** Which input this job is for (normalize and segment). */
  index: number;
  /** Reasons inputs could not be read, gathered along the way. */
  failures: string[];
  /** Set when a pass left paid work undone because this month's model budget is used up. */
  paused?: string;
  /** Forced passes that were paused or failed: still owed, so the next request does them. */
  unfinished?: PassName[];
  trigger: RunTrigger;
  force: PassName[];
  versions: Partial<Record<PassName, number>>;
}

let queue: JobQueue | null = null;

/** What an entry says when its processing broke off for no reason it can name. */
export const STOPPED = "Processing stopped unexpectedly. Try again.";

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
  try {
    await startChain(entryId, { force: options.force ?? [], versions: options.versions ?? {} }, async (chain, owed) => {
      const job: ChainJob = {
        entryId,
        chain,
        assetIds: assets.map((asset) => asset.id),
        index: 0,
        failures: [],
        trigger: options.trigger ?? "upload",
        force: owed.force as PassName[],
        versions: owed.versions,
      };
      await getQueue().send(job.assetIds.length > 0 ? QUEUES.normalize : QUEUES.extract, job);
    });
  } catch (error) {
    // Nothing was queued. Unless an earlier chain is still at work and will settle it, say so on the entry.
    await markNotStarted(entryId).catch(() => undefined);
    throw error;
  }
}

/** An entry can hold a chain whose job is gone (it failed), so what counts as at work is a job in the queue. */
async function markNotStarted(entryId: number): Promise<void> {
  const state = await chainState(entryId);
  if (!state || (state.chain && (await getQueue().liveEntries([entryId])).has(entryId))) return;
  await db()
    .updateTable("entries")
    .set({ status: "failed", status_detail: "Processing could not start. Try again.", updated_at: new Date() })
    .where("id", "=", entryId)
    .where("status", "in", ["saved", "processing"])
    .where("pipeline_chain", "is not distinct from", state.chain)
    .execute();
}

/** The handlers a worker runs, one per pass. */
export function pipelineHandlers(): Record<string, JobHandler> {
  return {
    [QUEUES.normalize]: guarded("normalize", normalizeJob),
    [QUEUES.segment]: guarded("segment", segmentJob),
    [QUEUES.extract]: guarded("extract", extractJob),
    [QUEUES.resolve]: guarded("resolve", resolveJob),
    [QUEUES.connect]: guarded("connect", connectJob),
    [QUEUES.propose]: guarded("propose", proposeJob),
  };
}

type Step = "normalize" | "segment" | "extract" | "resolve" | "connect" | "propose";
const AFTER_EXTRACT: Step[] = ["extract", "resolve", "connect", "propose"];

/**
 * Where a job sits in its chain: normalize for each input, segment for each
 * input, then extract, resolve, connect and propose. A chain with no inputs
 * starts at extract, which is then step 0.
 */
function stepOf(pass: Step, job: ChainJob): number {
  const inputs = job.assetIds.length;
  if (pass === "normalize") return job.index;
  if (pass === "segment") return inputs + job.index;
  return 2 * inputs + AFTER_EXTRACT.indexOf(pass);
}

/** The forced passes that are wholly done once this step is: not those paused or failed on the way. */
function finishedBy(pass: Step, job: ChainJob): PassName[] {
  return reachedBy(pass, job).filter((done) => !job.unfinished?.includes(done));
}

function reachedBy(pass: Step, job: ChainJob): PassName[] {
  const lastInput = job.index === job.assetIds.length - 1;
  if (pass === "normalize") return lastInput ? ["normalize"] : [];
  if (pass === "segment") return lastInput ? ["normalize", "segment"] : [];
  return ["normalize", "segment", ...AFTER_EXTRACT.slice(0, AFTER_EXTRACT.indexOf(pass) + 1)];
}

/** The job that follows this one in the chain, or null after propose. */
function nextOf(pass: Step, job: ChainJob): { name: string; job: ChainJob } | null {
  const more = job.index + 1 < job.assetIds.length;
  switch (pass) {
    case "normalize":
      return more ? { name: QUEUES.normalize, job: { ...job, index: job.index + 1 } } : { name: QUEUES.segment, job: { ...job, index: 0 } };
    case "segment":
      return more ? { name: QUEUES.segment, job: { ...job, index: job.index + 1 } } : { name: QUEUES.extract, job };
    case "extract":
      return { name: QUEUES.resolve, job };
    case "resolve":
      return { name: QUEUES.connect, job };
    case "connect":
      return { name: QUEUES.propose, job };
    case "propose":
      return null;
  }
}

/** Keeps a forced pass that was not done owed to the next request. */
function stillOwed(job: ChainJob, pass: PassName): void {
  if (job.force.includes(pass) && !job.unfinished?.includes(pass)) job.unfinished = [...(job.unfinished ?? []), pass];
}

const contextOf = (job: ChainJob): PassContext => ({
  trigger: job.trigger,
  versions: job.versions,
  onBudgetReached: (reason) => {
    job.paused ??= reason;
  },
});

async function normalizeJob(job: ChainJob, meta: JobMeta): Promise<void> {
  if (job.index === 0) await setStatus(job.entryId, "processing");

  const asset = await db().selectFrom("assets").selectAll().where("id", "=", job.assetIds[job.index]!).executeTakeFirst();
  if (asset && (await needsNormalize(asset, job.force))) {
    try {
      await normalize(asset, { ...contextOf(job), signal: meta.signal });
    } catch (error) {
      // This input could not be read. The others still can; the entry reports it at the end.
      if (error instanceof BudgetReached) {
        job.paused ??= error.message;
        stillOwed(job, "normalize");
      } else if (!isInputFailure(error)) throw error;
      else job.failures.push((error as Error).message);
    }
  }

}

async function segmentJob(job: ChainJob): Promise<void> {
  const transcript = await currentTranscript(job.assetIds[job.index]!);
  if (transcript && (await needsSegment(transcript, job))) await segment(transcript, contextOf(job));
}

async function extractJob(job: ChainJob, meta: JobMeta): Promise<void> {
  await later(job, meta, "extract", () => extract(job.entryId, contextOf(job), { force: job.force.includes("extract") }));
}

async function resolveJob(job: ChainJob, meta: JobMeta): Promise<void> {
  await later(job, meta, "resolve", () => resolve(job.entryId, contextOf(job), { force: job.force.includes("resolve") }));
}

async function connectJob(job: ChainJob, meta: JobMeta): Promise<void> {
  // Three steps, each recorded on its own. One failing does not stop the next.
  await later(job, meta, "connect", () => connect(job.entryId, contextOf(job)));
  await later(job, meta, "connect", () => link(job.entryId, contextOf(job)));
  await later(job, meta, "connect", () => summarise(job.entryId, contextOf(job)));
}

async function proposeJob(job: ChainJob, meta: JobMeta): Promise<void> {
  await later(job, meta, "propose", () => propose(job.entryId, contextOf(job), { force: job.force.includes("propose") }));

  // The chain has settled: say how the entry reads now, and whether its inputs were all read.
  await refreshPreview(job.entryId);
  // Paused on the budget, the entry asks for a retry the same way a failure does.
  const problem = job.failures[0] ?? job.paused ?? null;
  await settle(job, problem ? "failed" : "ready", problem, !job.unfinished?.length);
}

/**
 * Sets the entry's status only while this job's chain is still the entry's,
 * so an older chain never overwrites what a newer request said. A chain that
 * reaches its end is finished and owes nothing more, unless a forced pass was
 * paused or failed on the way: then what it owes stays for the next request.
 */
async function settle(job: ChainJob, status: "ready" | "failed", detail: string | null, finished = true): Promise<void> {
  await db()
    .updateTable("entries")
    .set({
      status,
      status_detail: detail,
      processed_at: new Date(),
      updated_at: new Date(),
      ...(finished ? { pipeline_chain: null, pipeline_owed: null } : {}),
    })
    .where("id", "=", job.entryId)
    .where((eb) => (job.chain ? eb("pipeline_chain", "=", job.chain) : eb("pipeline_chain", "is", null)))
    .execute();
}

/**
 * Runs one of the passes that only add to a captured entry. A provider outage
 * is still retried by the queue with a growing delay; when the retries run out,
 * or the pass fails any other way, the chain moves on. The pipeline run records
 * what went wrong, and the pass can be run again later.
 */
async function later(job: ChainJob, meta: JobMeta, pass: PassName, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (error instanceof BudgetReached) {
      job.paused ??= error.message;
      stillOwed(job, pass);
      return;
    }
    if (error instanceof TransientError && !meta.lastAttempt) throw error;
    stillOwed(job, pass);
    console.warn(`${pass} pass failed for entry ${job.entryId}: ${(error as Error).constructor.name}`);
  }
}

/**
 * What happens when a job fails. A provider outage is retried by the queue with
 * a growing delay, and only when the retries run out is the entry marked
 * failed. Anything else is a bug: the entry is marked so you can retry it
 * yourself, and the job is not run again. The entry itself is never lost.
 */
function guarded(pass: Step, handler: (job: ChainJob, meta: JobMeta) => Promise<void>): JobHandler {
  const run = (payload: ChainJob, meta: JobMeta) =>
    withEntryLock(payload.entryId, meta.signal, async (signal) => {
      const state = await chainState(payload.entryId);
      // A newer request has replaced this chain: stop quietly, queue nothing.
      if (!state || (state.chain ?? null) !== (payload.chain ?? null)) return;
      const step = stepOf(pass, payload);
      if (payload.chain) {
        // This step was done and the next queued, but that may not have reached the queue: queue it again.
        // A copy of a job is harmless: it waits for the lock, then finds its step done.
        if (step === state.step - 1) {
          const next = nextOf(pass, payload);
          if (next) await getQueue().send(next.name, { ...next.job, ...state.owed?.carried });
          return;
        }
        // Delivered again after the chain moved on, or ahead of its turn: not this job's to do.
        if (step !== state.step) return;
      }
      try {
        await handler(payload, { ...meta, signal });
        // The lock went while the work ran: the step is not counted done, and the retry does it again.
        if (signal.aborted) throw signal.reason ?? new Error("The job was stopped");
        // Recorded done before the next job is queued, so a copy of this job never repeats its work.
        if (payload.chain) {
          const carried = { failures: payload.failures, paused: payload.paused, unfinished: payload.unfinished };
          await advanceChain(payload.entryId, payload.chain, step, state.owed, finishedBy(pass, payload), carried);
        }
        const next = nextOf(pass, payload);
        if (next) await getQueue().send(next.name, next.job);
      } catch (error) {
        // Told to stop (the queue gave up on this attempt, or the lock was lost): the retry takes over.
        if (signal.aborted) throw error;
        // An unfinished chain keeps what it owes, so the retry you start takes it over.
        if (error instanceof TransientError) {
          if (!meta.lastAttempt) throw error;
          await settle(payload, "failed", error.message, false).catch(() => undefined);
          return;
        }
        console.error(`pipeline job failed for entry ${payload.entryId}: ${(error as Error).constructor.name}`);
        await settle(payload, "failed", STOPPED, false).catch(() => undefined);
      }
    });

  // What goes wrong around the work (waiting for the lock, a lost lock, the
  // database) is retried by the queue; on the last attempt the entry is
  // settled as failed, so it never stays "processing" with no job left.
  return async (payload: ChainJob, meta: JobMeta) => {
    try {
      await run(payload, meta);
    } catch (error) {
      if (!meta.lastAttempt) throw error;
      console.error(`pipeline job gave up for entry ${payload.entryId}: ${(error as Error).constructor.name}`);
      const said = error instanceof TransientError && !(error instanceof LockLost) ? error.message : STOPPED;
      await settle(payload, "failed", said, false).catch(() => undefined);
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
    .select(["moments.id", "pipeline_runs.output"])
    .where("moments.transcript_id", "=", transcript.id)
    .where("moments.active", "=", true)
    .where("pipeline_runs.rule_version", "=", label)
    .executeTakeFirst();
  if (!done) return true;
  // Split by the rules only for the budget: split again by the model once the budget allows.
  if ((done.output as { for_budget?: boolean } | null)?.for_budget) return !(await budgetStop());
  return false;
}
