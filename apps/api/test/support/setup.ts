import { rm } from "node:fs/promises";
import { afterAll, beforeEach } from "vitest";
import { ai } from "../../src/ai";
import { clearThrottles } from "../../src/auth/throttle";
import { config } from "../../src/config";
import { closeDb, getPool } from "../../src/db";
import { syncRulebooks } from "../../src/domain/rulebooks";
import { pipelineHandlers, setQueue } from "../../src/pipeline";
import { MemoryQueue } from "../../src/pipeline/queue";

// Every test starts from an empty journal, fresh rulebooks, no models
// configured, and an in-memory job queue that runs only when the test says so.

export let queue: MemoryQueue;

beforeEach(async () => {
  await getPool().query(
    "TRUNCATE reminders, events, tasks, suggestions, links, mentions, extracted_items, entities, level_changes, evidence, core_memories, moments, transcripts, pipeline_runs, files, assets, entries, devices, sessions, users, rulebooks RESTART IDENTITY CASCADE",
  );
  await syncRulebooks();
  await rm(config().storage.root, { recursive: true, force: true });
  clearThrottles();
  ai.reset();

  queue = new MemoryQueue();
  await queue.work(pipelineHandlers());
  setQueue(queue);
});

afterAll(async () => {
  await closeDb();
});
