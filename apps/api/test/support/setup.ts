import { rm } from "node:fs/promises";
import { afterAll, afterEach, beforeEach } from "vitest";
import { ai } from "../../src/ai";
import { clearThrottles } from "../../src/auth/throttle";
import { config } from "../../src/config";
import { closeDb, getPool } from "../../src/db";
import { syncRulebooks } from "../../src/domain/rulebooks";
import { importHandlers } from "../../src/imports/jobs";
import { readingHandlers, watchReading } from "../../src/imports/reading";
import { pipelineHandlers, setQueue } from "../../src/pipeline";
import { MemoryQueue } from "../../src/pipeline/queue";

// Every test starts from an empty journal, fresh rulebooks, no models
// configured, and an in-memory job queue that runs only when the test says so.
//
// Nothing from the developer's shell chooses a model or carries a key into a
// test: every AI setting, vendor key and vendor address is cleared before each
// test and put back after it, and a test that wants one sets it itself. The
// same goes for backup settings, so no test can reach a real bucket. And no
// request may leave this machine: fetch refuses any host that is not local.

export let queue: MemoryQueue;

const VENDOR_SETTING = /^(AI_|BACKUP_|SPEECH_LANGUAGES$|(SECOND_SELF_)?(OPENAI|ASSEMBLYAI|DEEPGRAM|GEMINI|ANTHROPIC)_API_KEY$|SECOND_SELF_.*_(BASE_URL|WORKSPACE_ID)$|(OPENAI|GEMINI|ANTHROPIC)_BASE_URL$|ANTHROPIC_(AUTH_TOKEN|WORKSPACE_ID)$)/;
let shell: Record<string, string> = {};

const LOCAL = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (!LOCAL.has(url.hostname)) throw new TypeError(`A test tried to reach ${url.hostname}, which is not a local address`);
  return realFetch(input, init);
}) as typeof fetch;

beforeEach(async () => {
  shell = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (VENDOR_SETTING.test(key) && value !== undefined) {
      shell[key] = value;
      delete process.env[key];
    }
  }

  await getPool().query(
    "TRUNCATE import_items, imports, letters, chapters, decisions, track_days, tracks, track_groups, reminders, events, tasks, suggestions, links, mentions, extracted_items, entities, level_changes, evidence, core_memories, moments, transcripts, pipeline_runs, vendor_transcripts, backup_files, backup_runs, files, assets, entries, devices, sessions, users, rulebooks RESTART IDENTITY CASCADE",
  );
  await syncRulebooks();
  await rm(config().storage.root, { recursive: true, force: true });
  clearThrottles();
  ai.reset();

  queue = new MemoryQueue();
  await queue.work({ ...pipelineHandlers(), ...importHandlers(), ...readingHandlers() });
  setQueue(queue);
  watchReading();
});

afterEach(() => {
  for (const key of Object.keys(process.env)) if (VENDOR_SETTING.test(key)) delete process.env[key];
  Object.assign(process.env, shell);
});

afterAll(async () => {
  await closeDb();
});
