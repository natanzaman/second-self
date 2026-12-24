import { afterEach, describe, expect, test, vi } from "vitest";
import { AiError, ai } from "../src/ai";
import { db } from "../src/db";
import { setStatus } from "../src/domain/entries";
import { correctTranscript } from "../src/domain/transcripts";
import { enqueueProcessing, pipelineHandlers, setQueue } from "../src/pipeline";
import { MemoryQueue } from "../src/pipeline/queue";
import { FakeSpeech } from "./support/fake-ai";
import { RoutedLlm } from "./support/fake-extraction";
import { wait } from "./support/gated";
import { activeMoments, client, createOwner, currentTranscriptOf, firstAsset, mediaEntry, process as run, reload, textEntry } from "./support/helpers";
import { mediaFiles } from "./support/media-files";
import { queue } from "./support/setup";

// An entry must never be left "saved" or "processing" with no job, and what a
// chain was asked to redo must outlive a pause, a failure or a crash.

const said = (text: string) => new FakeSpeech([{ text, start_ms: 0, end_ms: 1800, confidence: 0.9 }]);
const NOT_STARTED = "Processing could not start. Try again.";

afterEach(() => vi.restoreAllMocks());

test("a job picked up before its chain is committed waits for the commit", async () => {
  class Eager extends MemoryQueue {
    first: Promise<void> | null = null;
    override async send(name: string, payload: object): Promise<void> {
      await super.send(name, payload);
      if (this.first) return;
      this.first = this.drain();
      await wait(100);
    }
  }
  const eager = new Eager();
  await eager.work(pipelineHandlers());
  setQueue(eager);

  const entry = await textEntry("A quiet day at home.");
  await enqueueProcessing(entry.id);
  await eager.first;
  await eager.drain();
  expect((await reload(entry)).status).toBe("ready");
});

describe("when the queue cannot take the job", () => {
  test("a new entry is marked failed, not left saved", async () => {
    const entry = await textEntry("A quiet day at home.");
    vi.spyOn(queue, "send").mockRejectedValueOnce(new Error("queue down"));
    await expect(enqueueProcessing(entry.id)).rejects.toThrow("queue down");
    const after = await reload(entry);
    expect([after.status, after.status_detail]).toEqual(["failed", NOT_STARTED]);
  });

  test("a repeated create queues an entry that was saved but never queued, and only that one", async () => {
    const api = await client();
    await api.signIn(await createOwner());
    const body = { client_uid: "phone-1", inputs: [{ kind: "text", text: "A quiet day at home." }] };
    const created = await api.post("/api/entries", body);
    const id = created.json.entry.id as number;
    // The process died between saving the entry and queueing it.
    queue.clear();
    await db().updateTable("entries").set({ status: "saved", pipeline_chain: null, pipeline_owed: null }).where("id", "=", id).execute();

    expect((await api.post("/api/entries", body)).status).toBe(200);
    expect(queue.ready).toHaveLength(1);
    expect((await api.post("/api/entries", body)).status).toBe(200);
    expect(queue.ready).toHaveLength(1);
  });

  test("a retry over a chain that is dead is marked failed; over one still at work it is left to it", async () => {
    const broken = { provider: "fake", model: "broken", transcribe: async () => { throw new Error("a bug"); } };
    const dead = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await ai.with({ speech_to_text: broken as never }, () => run(dead));
    expect((await reload(dead)).pipeline_chain).not.toBeNull();

    await setStatus(dead.id, "processing");
    const send = vi.spyOn(queue, "send").mockRejectedValueOnce(new Error("queue down"));
    await expect(enqueueProcessing(dead.id)).rejects.toThrow("queue down");
    expect((await reload(dead)).status).toBe("failed");

    const live = await textEntry("A quiet day at home.");
    await enqueueProcessing(live.id);
    await setStatus(live.id, "processing");
    send.mockRejectedValueOnce(new Error("queue down"));
    await expect(enqueueProcessing(live.id)).rejects.toThrow("queue down");
    expect((await reload(live)).status).toBe("processing");
  });
});

test("a correction made while the recording is read again stays the current text", async () => {
  const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
  await ai.with({ speech_to_text: said("I walked to the arbour.") }, () => run(entry));
  const asset = await firstAsset(entry);

  const speech = said("I walked to the arbour again.");
  const read = speech.transcribe.bind(speech);
  speech.transcribe = async (...args) => {
    await correctTranscript(await currentTranscriptOf(asset), "I walked to the harbour.");
    return read(...args);
  };
  await ai.with({ speech_to_text: speech }, () => run(entry, { trigger: "rerun", force: ["normalize"] }));

  const versions = await db().selectFrom("transcripts").select(["version", "source", "current"]).where("asset_id", "=", asset.id).orderBy("version").execute();
  expect(versions).toEqual([
    { version: 1, source: "machine", current: false },
    { version: 2, source: "user", current: true },
    { version: 3, source: "machine", current: false },
  ]);
  expect((await activeMoments(entry)).map((moment) => moment.text)).toEqual(["I walked to the harbour."]);
  expect((await reload(entry)).status).toBe("ready");
});

describe("what a chain still owes", () => {
  test("a forced pass paused on the budget is done by the next plain retry", async () => {
    const llm = new RoutedLlm();
    const entry = await textEntry("A quiet day at home.");
    await ai.with({ llm }, async () => {
      await run(entry);
      expect(llm.count("extraction")).toBe(1);

      process.env.AI_MONTHLY_LIMIT_USD = "0.000001";
      const paused = await run(entry, { trigger: "correction", force: ["extract"] });
      expect(paused.status_detail).toMatch(/^Paused/);
      expect(llm.count("extraction")).toBe(1);

      process.env.AI_MONTHLY_LIMIT_USD = "none";
      expect((await run(entry)).status).toBe("ready");
      expect(llm.count("extraction")).toBe(2);
      // Done once: the retry after that owes nothing.
      await run(entry);
      expect(llm.count("extraction")).toBe(2);
    });
  });

  test("a forced pass that failed is done by the next plain retry", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let fail = false;
    let calls = 0;
    const llm = new RoutedLlm({
      extraction: () => {
        calls += 1;
        if (fail) throw new AiError("The model's answer could not be read");
        return { extractions: [] };
      },
    });
    const entry = await textEntry("A quiet day at home.");
    await ai.with({ llm }, async () => {
      await run(entry);
      fail = true;
      await run(entry, { trigger: "correction", force: ["extract"] });
      fail = false;
      expect(calls).toBe(2);
      await run(entry);
      expect(calls).toBe(3);
    });
    expect((await reload(entry)).pipeline_owed).toBeNull();
  });

  test("an input that could not be read is still reported when a crash loses the next job", async () => {
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");
    await ai.with({ speech_to_text: said("") }, async () => {
      await enqueueProcessing(entry.id);
      const copy = structuredClone(queue.ready[0]!);
      await queue.drainOne();
      queue.ready = [copy]; // the next job never reached the queue; this one is handed out again
      await queue.drain();
    });
    const after = await reload(entry);
    expect([after.status, after.status_detail]).toEqual(["failed", "No speech was found in this recording"]);
  });
});
