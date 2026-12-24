import { sql } from "kysely";
import { PgBoss, type Job } from "pg-boss";
import { db } from "../db";

// The job queue. Jobs live in Postgres (pg-boss, in its own schema), so a job
// survives a restart and a failed one is retried with a growing delay.
//
// The pipeline only needs the small interface below. pg-boss answers it in the
// running app; tests use the in-memory queue, which runs jobs on demand so a
// test decides exactly when work happens.

/** How many times a job is retried after its first attempt. */
export const RETRY_LIMIT = 5;

export interface JobMeta {
  /** 0 for the first attempt. */
  attempt: number;
  /** True when a failure now will not be retried. */
  lastAttempt: boolean;
  /**
   * Aborted when the queue has given up on this attempt (it ran past its
   * expiry and was failed into a retry). Long work stops on it, so a retry
   * never runs beside an attempt that is still going.
   */
  signal?: AbortSignal;
}

/** How long a job may run before pg-boss fails it into a retry. */
const EXPIRE_SECONDS = 3600;
/** An import's jobs read a zip of up to several gigabytes and copy its files one at a time. */
const IMPORT_EXPIRE_SECONDS = 3 * 3600;

/**
 * How long a job's worker may go quiet before pg-boss counts it dead. While a
 * worker runs a job, pg-boss refreshes the job's heartbeat every half of this,
 * however long the job takes, so a live transcription keeps its claim until
 * its expiry. A worker that died (a crash, a restart mid-job) stops refreshing,
 * and pg-boss's supervisor (every minute) fails the job into a retry: within
 * about two minutes instead of at the expiry. If pg-boss itself finds the
 * claim gone, it aborts the job's signal, so long work stops; and a retry
 * waits on the entry's lock (./chain.ts) while an older attempt still works.
 *
 * Nothing is done at boot about jobs still active: on Render a deploy starts
 * the new instance while the old one is still finishing its jobs, and those
 * are alive. The heartbeat tells the two cases apart.
 */
export const HEARTBEAT_SECONDS = 60;

/**
 * The normalize pass sends a whole recording to a speech service in one
 * request, which may take up to SPEECH_BUDGET_MS (90 minutes) after the audio
 * copy is made; three hours keeps every attempt well inside its expiry.
 */
const LONGER: Record<string, number> = {
  "pipeline.normalize": 3 * 3600,
  // The first backup uploads every stored file (up to the 10 GB disk); later ones only what is new.
  "backup.nightly": 12 * 3600, // a run stops itself an hour before this (BACKUP_DEADLINE_MS)
};

export function expireInSeconds(queue: string): number {
  return LONGER[queue] ?? (queue.startsWith("imports.") ? IMPORT_EXPIRE_SECONDS : EXPIRE_SECONDS);
}

/**
 * How a worker hears of a job. Every queue is made with pg-boss's `notify`: a
 * job that can run now is announced (Postgres LISTEN/NOTIFY, in the insert's
 * own transaction), and an idle worker takes it at once. So an entry's chain of
 * passes runs without a wait between steps, and idle workers rarely ask.
 *
 * The slower poll is for what nothing announces: a retry whose delay (15 s or
 * more) has passed starts up to 10 s late, and so does any job whose
 * announcement was lost. The minute's schedules are announced like any job.
 *
 * The listener is a connection of its own, outside the pool. If it cannot be
 * made at boot, pg-boss warns and workers keep the one-second poll. If it drops
 * later, pg-boss reconnects (after a second, then backing off to 30) and has
 * every worker look once; until then the slower poll carries the jobs.
 */
const POLL_SECONDS = 1;
const NOTIFIED_POLL_SECONDS = 10;

export type JobHandler = (payload: any, meta: JobMeta) => Promise<void>;

export interface SendOptions {
  /** Batch work (an import): it waits behind every job sent without this. */
  background?: boolean;
}

/** pg-boss takes the highest first; a job sent without one has 0. */
const BACKGROUND_PRIORITY = -10;

export interface JobQueue {
  send(name: string, payload: object, options?: SendOptions): Promise<void>;
  /** Which of these entries have a pipeline job that is waiting, waiting to be retried, or running. */
  liveEntries(ids: number[]): Promise<Set<number>>;
  /** Start running jobs for these queues in this process. */
  work(handlers: Record<string, JobHandler>): Promise<void>;
  stop(): Promise<void>;
}

/** What kind of warning pg-boss gave, and nothing else about it. */
function warningType(warning: { data?: unknown }): string {
  const type = (warning.data as { type?: unknown } | null | undefined)?.type;
  return typeof type === "string" ? type : "unspecified";
}

export class PgBossQueue implements JobQueue {
  private boss: PgBoss;
  private started: Promise<unknown> | null = null;
  private queues = new Set<string>();

  constructor(
    connectionString: string,
    private options: {
      concurrency: number;
      /** Tests only: poll exactly this often, whether or not jobs are announced. */
      pollingIntervalSeconds?: number;
      /** Tests only: a shorter heartbeat (at least 10) and a faster supervisor. */
      heartbeatSeconds?: number;
      superviseIntervalSeconds?: number;
    } = { concurrency: 2 },
  ) {
    const supervise = options.superviseIntervalSeconds;
    this.boss = new PgBoss({ connectionString, max: 4, useListenNotify: true, ...(supervise ? { superviseIntervalSeconds: supervise, monitorIntervalSeconds: supervise } : {}) });
    // Journal content can sit in job payloads; never print the error objects whole.
    this.boss.on("error", (error) => console.error(`job queue error: ${(error as Error).name}`));
    // A warning's message and data can quote a query and its values: its type only.
    this.boss.on("warning", (warning) => console.warn(`job queue warning: ${warningType(warning)}`));
  }

  private async ready(name: string): Promise<void> {
    this.started ??= this.boss.start();
    await this.started;
    if (this.queues.has(name)) return;
    const options = {
      retryLimit: RETRY_LIMIT,
      retryDelay: 15,
      retryBackoff: true,
      retryDelayMax: 600,
      // Transcribing a long recording takes a while; do not hand the job to someone else mid-way.
      expireInSeconds: expireInSeconds(name),
      // But a job whose worker died is retried within minutes.
      heartbeatSeconds: this.options.heartbeatSeconds ?? HEARTBEAT_SECONDS,
      notify: true,
    };
    await this.boss.createQueue(name, options);
    // A queue made by an earlier version keeps its old settings unless they are updated.
    await this.boss.updateQueue(name, options);
    this.queues.add(name);
  }

  async send(name: string, payload: object, options: SendOptions = {}): Promise<void> {
    await this.ready(name);
    await this.boss.send(name, payload, options.background ? { priority: BACKGROUND_PRIORITY } : {});
  }

  async liveEntries(ids: number[]): Promise<Set<number>> {
    this.started ??= this.boss.start();
    await this.started;
    // Anything not known to be over counts as live.
    const { rows } = await sql<{ id: string }>`
      SELECT DISTINCT data->>'entryId' AS id FROM pgboss.job
      WHERE name LIKE 'pipeline.%' AND state NOT IN ('completed', 'cancelled', 'failed') AND data->>'entryId' = ANY(${ids.map(String)})
    `.execute(db());
    return new Set(rows.map((row) => Number(row.id)));
  }

  async work(handlers: Record<string, JobHandler>): Promise<void> {
    for (const [name, handler] of Object.entries(handlers)) {
      await this.ready(name);
      for (let worker = 0; worker < this.options.concurrency; worker++) {
        // With several workers, one per pipeline queue leaves batch work alone, so a new entry never waits for a long one to end.
        const reserved = worker === 0 && this.options.concurrency > 1 && name.startsWith("pipeline.");
        await this.startWorker(name, (job) => handler(job.data, { attempt: job.retryCount, lastAttempt: job.retryCount >= RETRY_LIMIT, signal: job.signal }), reserved ? { minPriority: 0 } : {});
      }
    }
  }

  /** One worker, which takes one job at a time. */
  private async startWorker(name: string, run: (job: Job<any>) => Promise<unknown>, only: { minPriority?: number } = {}): Promise<void> {
    const fixed = this.options.pollingIntervalSeconds;
    let id: string | undefined;
    id = await this.boss.work(
      name,
      { pollingIntervalSeconds: fixed ?? POLL_SECONDS, notifyPollingIntervalSeconds: fixed ?? NOTIFIED_POLL_SECONDS, ...only },
      async (jobs) => {
        try {
          for (const job of jobs) await run(job);
        } finally {
          // Look again straight away: jobs announced while every worker was busy are still waiting.
          if (id) this.boss.notifyWorker(id);
        }
      },
    );
  }

  /**
   * Runs `handler` on a cron schedule (to the minute). The schedule lives in
   * Postgres with the jobs, so several processes share it and each tick runs once.
   */
  async schedule(name: string, cron: string, handler: (meta: { signal?: AbortSignal }) => Promise<unknown>): Promise<void> {
    await this.ready(name);
    await this.boss.schedule(name, cron);
    // The job's signal aborts when pg-boss gives up on it, so long work stops.
    await this.startWorker(name, (job) => handler({ signal: job.signal }));
  }

  /** Removes a schedule an earlier boot made, so a job that is turned off stops being sent. */
  async unschedule(name: string): Promise<void> {
    this.started ??= this.boss.start();
    await this.started;
    await this.boss.unschedule(name);
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    await this.started;
    await this.boss.stop({ graceful: true, timeout: 10_000 });
  }
}

interface MemoryJob {
  name: string;
  payload: object;
  attempt: number;
  background?: boolean;
}

/**
 * A queue held in memory. Nothing runs until `drain` is called; a job that
 * throws is set aside to retry, the way pg-boss would schedule it for later.
 */
export class MemoryQueue implements JobQueue {
  private handlers: Record<string, JobHandler> = {};
  /** Jobs ready to run. */
  ready: MemoryJob[] = [];
  /** Jobs that failed and are waiting for their retry. */
  retrying: MemoryJob[] = [];
  private running = new Set<MemoryJob>();
  /** Every job run so far, in order, by queue name. */
  ran: string[] = [];
  /** The errors thrown by jobs during the last drain. */
  errors: Error[] = [];
  /** The stop signal handed to each job run, in order. */
  signals: AbortSignal[] = [];
  /** What aborts each of those signals, so a test can give up on an attempt. */
  stoppers: AbortController[] = [];

  async send(name: string, payload: object, options: SendOptions = {}): Promise<void> {
    // Through JSON, as a real queue would carry it.
    this.ready.push({ name, payload: JSON.parse(JSON.stringify(payload)), attempt: 0, ...(options.background ? { background: true } : {}) });
  }

  /** The next job to run: the oldest, background ones last. */
  private take(): MemoryJob | undefined {
    const first = this.ready.findIndex((job) => !job.background);
    return this.ready.splice(Math.max(first, 0), 1)[0];
  }

  async liveEntries(ids: number[]): Promise<Set<number>> {
    const jobs = [...this.ready, ...this.retrying, ...this.running];
    return new Set(jobs.map((job) => (job.payload as { entryId: number }).entryId).filter((id) => ids.includes(id)));
  }

  async work(handlers: Record<string, JobHandler>): Promise<void> {
    this.handlers = { ...this.handlers, ...handlers };
  }

  async stop(): Promise<void> {}

  /** Runs every ready job, and every job those enqueue, to completion. */
  async drain(options: { retry?: boolean } = {}): Promise<void> {
    this.errors = [];
    for (;;) {
      const job = this.take();
      if (!job) {
        if (!options.retry || this.retrying.length === 0) return;
        this.retryNow();
        continue;
      }
      await this.run(job);
    }
  }

  /** Runs only the next ready job, so a test can step through a chain. */
  async drainOne(): Promise<void> {
    const job = this.take();
    if (job) await this.run(job);
  }

  private async run(job: MemoryJob): Promise<void> {
    const handler = this.handlers[job.name];
    if (!handler) throw new Error(`No handler for ${job.name}`);

    this.ran.push(job.name);
    const stopper = new AbortController();
    const signal = stopper.signal;
    this.stoppers.push(stopper);
    this.signals.push(signal);
    this.running.add(job);
    try {
      await handler(job.payload, { attempt: job.attempt, lastAttempt: job.attempt >= RETRY_LIMIT, signal });
    } catch (error) {
      this.errors.push(error as Error);
      if (job.attempt < RETRY_LIMIT) this.retrying.push({ ...job, attempt: job.attempt + 1 });
    } finally {
      this.running.delete(job);
    }
  }

  /** Time passes: the jobs waiting on a retry become ready. */
  retryNow(): void {
    this.ready.push(...this.retrying);
    this.retrying = [];
  }

  clear(): void {
    this.ready = [];
    this.retrying = [];
    this.ran = [];
    this.errors = [];
  }
}
