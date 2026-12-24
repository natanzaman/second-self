// Stopping a process that was asked to. Render kills it 30 seconds after
// SIGTERM, so every step has a limit, and the limits add up to less than that.

export interface StopLimits {
  /** How long requests under way may finish before the queue stops too: an entry just saved still has to queue its processing. */
  headStartMs: number;
  /** After this long, connections still open (a paused media player) are cut. */
  httpMs: number;
  /** The queue gives running jobs 10 seconds (src/pipeline/queue.ts), then puts them back. */
  queueMs: number;
  dbMs: number;
}

const LIMITS: StopLimits = { headStartMs: 2_000, httpMs: 10_000, queueMs: 15_000, dbMs: 3_000 };

export interface StopParts {
  app?: { close(): PromiseLike<unknown>; server: { closeAllConnections(): void } };
  stopQueue(): Promise<unknown>;
  closeDb(): Promise<unknown>;
  exit(code: number): void;
  limits?: StopLimits;
}

/** True when the work settled in time. A failure is logged by name and passed over: the process is ending either way. */
async function within(what: string, ms: number, work: () => PromiseLike<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  const done = (async () => {
    try {
      await work();
    } catch (error) {
      console.error(`stopping: ${what} failed: ${(error as Error)?.name ?? "error"}`);
    }
    return true;
  })();
  const inTime = await Promise.race([done, late]);
  clearTimeout(timer);
  return inTime;
}

/** The signal handler: closes HTTP and stops the queue side by side, then the database, then exits. Later signals are ignored. */
export function stopper({ app, stopQueue, closeDb, exit, limits = LIMITS }: StopParts): () => Promise<void> {
  let stopping = false;
  return async () => {
    if (stopping) return;
    stopping = true;
    const http = app
      ? within("the web server", limits.httpMs, () => app.close()).then((closed) => {
          if (!closed) app.server.closeAllConnections();
        })
      : Promise.resolve();
    const queue = within("requests under way", limits.headStartMs, () => http).then(() => within("the job queue", limits.queueMs, stopQueue));
    await Promise.all([http, queue]);
    await within("the database", limits.dbMs, closeDb);
    exit(0);
  };
}
