import type { EntryAiMode } from "@second-self/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ai } from "../src/ai";
import { currentMeter } from "../src/ai/metering";
import { config } from "../src/config";
import { db } from "../src/db";
import type { EntityRow, EntryRow } from "../src/db/schema";
import { findEntry } from "../src/domain/entries";
import { entryDetail, entrySummaries } from "../src/domain/present";
import { correctTranscript } from "../src/domain/transcripts";
import { QUEUES, enqueueProcessing, onChainSettled, pipelineHandlers, setQueue } from "../src/pipeline";
import { BudgetReached } from "../src/pipeline/budget";
import { setPaidCallGate } from "../src/pipeline/pass";
import { MemoryQueue, PgBossQueue, RETRY_LIMIT, expireInSeconds } from "../src/pipeline/queue";
import { FakeEmbedding, FakeSpeech, FakeVision, Unavailable } from "./support/fake-ai";
import { RoutedLlm, deciding, extracting, intention, mention } from "./support/fake-extraction";
import { Client, activeMoments, addAsset, assetsOf, attachFile, client, createOwner, currentTranscriptOf, firstAsset, performJobs, process, reload, runsOf, today } from "./support/helpers";
import { mediaFiles } from "./support/media-files";
import { queue } from "./support/setup";

// An imported entry is saved with no model at all ("off"), and may later be
// read on request ("quiet"), which never makes a suggestion.

const FIRST = "We took the early boat out to the island and walked along the cliffs until the rain came in from the west.";
const SECOND = "In the evening we cooked fish on the beach. Everyone was tired, and nobody wanted to be the first to go to bed that night.";
const LATER = "Next summer I want to learn to sail. The harbour school runs a course in June, and it would be good to go with somebody.";
const LONG = `${FIRST}\n\n${SECOND} ${LATER}`;

/** Stands for every kind of model, and is never to be asked anything. */
class Forbidden {
  readonly provider = "fake";
  readonly model = "fake-forbidden";
  readonly maxDistance = 0.75;
  calls: string[] = [];
  private refuse(what: string): never {
    this.calls.push(what);
    throw new Error(`A model was asked: ${what}`);
  }
  async transcribe() { return this.refuse("transcribe"); }
  async readHandwriting() { return this.refuse("readHandwriting"); }
  async json() { return this.refuse("json"); }
  async embed() { return this.refuse("embed"); }
}
const everywhere = (model: Forbidden) => ({ llm: model, speech_to_text: model, vision: model, embedding: model }) as Parameters<typeof ai.with>[0];

/** An entry as an import saves it. */
async function imported(body: string | null, options: { mode?: EntryAiMode; on?: string; photo?: boolean; audio?: boolean } = {}): Promise<EntryRow> {
  const entry = await db()
    .insertInto("entries")
    .values({ kind: body === null ? "photo" : "text", origin: "imported", occurred_on: options.on ?? "2019-06-02", ai_mode: options.mode ?? "off" })
    .returningAll()
    .executeTakeFirstOrThrow();
  let position = 0;
  if (body !== null) await addAsset(entry, { kind: "text", body, position: position++ });
  if (options.photo) await attachFile(await addAsset(entry, { kind: "image", position: position++ }), mediaFiles.page(), "image/png");
  if (options.audio) await attachFile(await addAsset(entry, { kind: "audio", position: position++ }), mediaFiles.tone(), "audio/mp4");
  return entry;
}

const passesOf = async (entry: Pick<EntryRow, "id">) => (await runsOf(entry)).map((run) => run.pass);
const suggestions = () => db().selectFrom("suggestions").selectAll().execute();
const entities = () => db().selectFrom("entities").selectAll().orderBy("id").execute();
const named = async (name: string): Promise<EntityRow> => (await entities()).find((entity) => entity.name === name)!;
const texts = async (entry: Pick<EntryRow, "id">) => (await activeMoments(entry)).map((moment) => moment.text);

afterEach(() => {
  setPaidCallGate(null);
  vi.restoreAllMocks();
});

describe("off: an imported entry, and no model", () => {
  test("text becomes its transcript, the rules split it, and its recordings and pictures stay as they are", async () => {
    const model = new Forbidden();
    const entry = await imported(LONG, { photo: true, audio: true });
    const done = await ai.with(everywhere(model), () => process(entry));

    expect(model.calls).toEqual([]);
    expect([done.status, done.status_detail, done.pipeline_chain, done.pipeline_owed]).toEqual(["ready", null, null, null]);
    expect(done.preview).toContain("We took the early boat");
    expect((await currentTranscriptOf(await firstAsset(entry))).text).toBe(LONG);
    expect(await texts(entry)).toEqual([FIRST, `${SECOND} ${LATER}`]);
    expect((await assetsOf(entry)).map((asset) => [asset.kind, asset.status])).toEqual([["text", "transcribed"], ["image", "stored"], ["audio", "stored"]]);
    expect(await passesOf(entry)).toEqual(["normalize", "segment"]);
    expect((await runsOf(entry, "segment"))[0]!.output).toMatchObject({ method: "rules", without_model: true });
    expect(queue.ran).toEqual([QUEUES.normalize, QUEUES.segment, QUEUES.propose]);
  });

  test("an entry of only pictures settles as ready", async () => {
    const model = new Forbidden();
    const entry = await imported(null, { photo: true });
    const done = await ai.with(everywhere(model), () => process(entry));
    expect([done.status, done.pipeline_chain, model.calls]).toEqual(["ready", null, []]);
    expect(await runsOf(entry)).toEqual([]);
  });

  test("the API says how far models may read it", async () => {
    const entry = await imported("A short line.");
    expect((await entryDetail(await findEntry(entry.id))).ai).toBe("off");
    expect((await entrySummaries([entry]))[0]!.ai).toBe("off");
  });

  describe("whatever is asked of it later", () => {
    let api: Client;
    beforeEach(async () => {
      api = await client();
      await api.signIn(await createOwner());
    });

    test("a new date, a corrected transcript, every pass forced, and a rerun: still no model", async () => {
      const model = new Forbidden();
      const entry = await imported(LONG, { photo: true, audio: true });
      const settled = async () => {
        await performJobs();
        const now = await reload(entry);
        expect([now.status, now.pipeline_chain, now.pipeline_owed, now.ai_mode]).toEqual(["ready", null, null, "off"]);
      };
      await ai.with(everywhere(model), async () => {
        await process(entry);

        expect((await api.patch(`/api/entries/${entry.id}`, { occurred_on: "2019-06-03" })).status).toBe(200);
        await settled();

        const text = await firstAsset(entry);
        expect((await api.patch(`/api/inputs/${text.id}/transcript`, { text: `${FIRST}\n\n${LATER} ${SECOND}` })).status).toBe(200);
        await settled();
        expect(await texts(entry)).toEqual([FIRST, `${LATER} ${SECOND}`]);
        expect((await reload(entry)).preview).toContain("We took the early boat");

        const passes = ["normalize", "segment", "extract", "resolve", "connect", "propose"];
        expect((await api.post(`/api/entries/${entry.id}/reprocess`, { passes })).status).toBe(202);
        await settled();
        expect(await texts(entry)).toEqual([FIRST, `${LATER} ${SECOND}`]); // the correction stands

        await enqueueProcessing(entry.id, { trigger: "rerun", force: ["segment", "extract"] });
        await settled();
      });
      expect(model.calls).toEqual([]);
      expect(new Set(await passesOf(entry))).toEqual(new Set(["normalize", "segment"]));
      expect(await suggestions()).toEqual([]);
    });

    test("a recording added to it is transcribed, and nothing else runs", async () => {
      const model = new Forbidden();
      const speech = new FakeSpeech([{ text: "I remember that rain.", start_ms: 0, end_ms: 1500, confidence: 0.9 }]);
      const entry = await imported(LONG, { audio: true });
      await ai.with({ ...everywhere(model), speech_to_text: speech }, async () => {
        await process(entry);
        const signed = await api.upload(mediaFiles.tone(), "audio/mp4");
        expect((await api.post(`/api/entries/${entry.id}/inputs`, { kind: "audio", signed_id: signed })).status).toBe(201);
        await performJobs();
      });
      expect([speech.calls, model.calls]).toEqual([1, []]);
      expect((await assetsOf(entry)).map((asset) => [asset.role, asset.kind, asset.status])).toEqual([
        ["original", "text", "transcribed"], ["original", "audio", "stored"], ["addition", "audio", "transcribed"],
      ]);
      expect((await texts(entry)).at(-1)).toBe("I remember that rain.");
      expect((await reload(entry)).status).toBe("ready");
      expect(new Set(await passesOf(entry))).toEqual(new Set(["normalize", "segment"]));
    });
  });
});

describe("quiet: an imported entry, read on request", () => {
  const byParagraph = () => ({ moments: [{ first_sentence: 1, last_sentence: 1, label: "The island" }, { first_sentence: 2, last_sentence: 3, label: "The beach" }, { first_sentence: 4, last_sentence: 5, label: "Sailing" }] });

  test("split again by the model, read, matched and embedded, with no suggestion and no summary", async () => {
    const entry = await imported(LONG, { on: today(), photo: true, audio: true });
    await process(entry);
    const llm = new RoutedLlm({
      segment: byParagraph,
      extraction: extracting({
        "learn to sail": { mentions: [mention("sail", "interest", { name: "sailing", quote: "I want to learn to sail" })], items: [intention("Book the sailing course", "I want to learn to sail", "need")] },
      }),
    });
    const speech = new FakeSpeech([{ text: "Waves and wind.", start_ms: 0, end_ms: 1500, confidence: 0.9 }]);
    const vision = new Forbidden();
    const settled: number[] = [];
    const stop = onChainSettled((id) => settled.push(id));
    const done = await ai.with({ llm, speech_to_text: speech, vision, embedding: new FakeEmbedding() } as Parameters<typeof ai.with>[0], () => process(entry, { mode: "quiet", background: true }));
    stop();

    expect([done.status, done.status_detail, done.ai_mode, done.pipeline_chain]).toEqual(["ready", null, "quiet", null]);
    expect((await activeMoments(entry)).map((moment) => moment.label)).toEqual(["The island", "The beach", "Sailing", null]);
    expect((await activeMoments(entry)).every((moment) => moment.embedding !== null)).toBe(true);
    expect((await assetsOf(entry)).map((asset) => [asset.kind, asset.status])).toEqual([["text", "transcribed"], ["image", "stored"], ["audio", "transcribed"]]);
    expect([speech.calls, vision.calls]).toEqual([1, []]);
    expect((await entities()).map((entity) => [entity.name, entity.mention_count])).toEqual([["sailing", 1]]);
    expect(await db().selectFrom("extracted_items").select("kind").where("active", "=", true).execute()).toEqual([{ kind: "intention" }]);
    expect(await suggestions()).toEqual([]);
    expect([llm.count("summaries"), llm.count("done_match")]).toEqual([0, 0]);
    expect(await passesOf(entry)).not.toContain("propose");
    expect(settled).toEqual([entry.id]);

    // Asked again, everything is done: nothing is paid for twice.
    const paid = llm.calls.length;
    await ai.with({ llm, speech_to_text: speech, embedding: new FakeEmbedding() }, () => process(entry));
    expect([llm.calls.length, speech.calls]).toEqual([paid, 1]);
  });

  test("what stays unclear is kept in the run, and no question is asked", async () => {
    const own = await db().insertInto("entities").values({ kind: "person", name: "Katherine", aliases: "[]" }).returningAll().executeTakeFirstOrThrow();
    const body = "Had lunch with Katharine.";
    const llm = () => new RoutedLlm({ extraction: extracting({ Katharine: { mentions: [mention("Katharine", "person", { name: "Katharine", quote: body })] } }), resolution: deciding({ decision: "unclear" }) });

    const entry = await imported(body);
    await ai.with({ llm: llm() }, () => process(entry, { mode: "quiet" }));
    const [run] = await runsOf(entry, "resolve");
    expect((run!.output as { decisions: unknown[]; question_ids: number[] })).toMatchObject({ decisions: [{ how: "unclear", candidate_ids: [own.id] }], question_ids: [] });
    expect(await suggestions()).toEqual([]);
    // Your own entry asks, as it always has.
    await db().deleteFrom("mentions").execute();
    await db().deleteFrom("entities").where("id", "!=", own.id).execute();
    const full = await imported(body, { mode: "full", on: today() });
    await ai.with({ llm: llm() }, () => process(full));
    expect((await suggestions()).map((row) => row.kind)).toEqual(["question"]);
  });

  const SISTER = "Called my sister.";
  const DANA = "Dana rang back.";
  const SISTER_DANA = "My sister Dana came to stay.";
  const family = () =>
    new RoutedLlm({
      extraction: extracting({
        [SISTER]: { mentions: [mention("my sister", "person", { relation: "sister", quote: SISTER })] },
        [DANA]: { mentions: [mention("Dana", "person", { name: "Dana", quote: DANA })] },
        [SISTER_DANA]: { mentions: [mention("My sister Dana", "person", { name: "Dana", relation: "sister", quote: SISTER_DANA })] },
      }),
    });

  test("someone your own entry mentions is not renamed or taught a new name", async () => {
    await ai.with({ llm: family() }, async () => {
      await process(await imported(SISTER, { mode: "full", on: today() }));
      const before = await named("My sister");
      const old = await imported(SISTER_DANA);
      await process(old, { mode: "quiet" });
      const [after, ...others] = await entities();
      expect(others).toEqual([]);
      expect([after!.name, after!.aliases, after!.relation]).toEqual([before.name, before.aliases, before.relation]);
      expect(after!.mention_count).toBe(2); // it is still known to be her
    });
  });

  test("two people are merged only when neither is in an entry of your own", async () => {
    await ai.with({ llm: family() }, async () => {
      await process(await imported(SISTER, { mode: "full", on: today() }));
      await process(await imported(DANA), { mode: "quiet" });
      await process(await imported(SISTER_DANA), { mode: "quiet" });
      expect((await entities()).map((entity) => [entity.name, entity.merged_into_id])).toEqual([["My sister", null], ["Dana", null]]);
    });
  });

  test("among imported entries alone, people are renamed and merged as always", async () => {
    await ai.with({ llm: family() }, async () => {
      await process(await imported(SISTER), { mode: "quiet" });
      await process(await imported(SISTER_DANA), { mode: "quiet" });
    });
    expect((await entities()).map((entity) => entity.name)).toEqual(["Dana"]);
  });

  test("its wishes do not count toward a goal of yours", async () => {
    const body = "I wish I could learn the cello.";
    const llm = new RoutedLlm({ extraction: extracting({ cello: { items: [intention("Learn the cello", body, "wish")] } }) });
    await ai.with({ llm }, async () => {
      for (let n = 0; n < 2; n++) await process(await imported(body, { on: today() }), { mode: "quiet" });
      await process(await imported(body, { mode: "full", on: today() }));
      expect(await suggestions()).toEqual([]);
      for (let n = 0; n < 2; n++) await process(await imported(body, { mode: "full", on: today() }));
    });
    expect((await suggestions()).map((row) => row.kind)).toEqual(["goal"]);
  });

  test("a paid call can be stopped by a second gate, and the entry says why", async () => {
    const asked: [number, boolean][] = [];
    setPaidCallGate(async (entryId) => {
      asked.push([entryId, currentMeter() !== undefined]);
      throw new BudgetReached("Paused: the limit for this import is reached.");
    });
    const llm = new RoutedLlm();
    const entry = await imported("A short line.");
    const settled: number[] = [];
    const stop = onChainSettled((id) => settled.push(id));
    const done = await ai.with({ llm }, () => process(entry, { mode: "quiet" }));
    stop();
    expect([done.status, done.status_detail]).toEqual(["failed", "Paused: the limit for this import is reached."]);
    expect([asked, llm.calls, settled]).toEqual([[[entry.id, true]], [], [entry.id]]);
    // With the gate gone, a retry reads it.
    setPaidCallGate(null);
    expect((await ai.with({ llm }, () => process(entry))).status).toBe("ready");
    expect(llm.count("extraction")).toBe(1);
  });
});

describe("the settled hook", () => {
  test("fires for a quiet entry only, and a listener that throws is logged by its class alone", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const settled: number[] = [];
    const stops = [onChainSettled(() => { throw new TypeError("my journal text"); }), onChainSettled(async (id) => void settled.push(id))];
    const [full, off, quiet] = [await imported("One.", { mode: "full" }), await imported("Two."), await imported("Three.")];
    await process(full);
    await process(off);
    await process(quiet, { mode: "quiet" });
    expect(settled).toEqual([quiet.id]);
    expect((await reload(quiet)).status).toBe("ready");
    expect(errors.mock.calls).toEqual([[`settled listener failed for entry ${quiet.id}: TypeError`]]);

    stops.forEach((stop) => stop());
    await process(quiet);
    expect(settled).toEqual([quiet.id]);
  });

  test("fires when the chain fails: a bug, an outage that lasts, and a job given up on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const settled: number[] = [];
    const stop = onChainSettled((id) => settled.push(id));

    // A job that breaks for no reason it can name.
    const broken = await imported("One.");
    await db().updateTable("assets").set({ kind: "text" }).where("entry_id", "=", broken.id).execute();
    await enqueueProcessing(broken.id, { mode: "quiet" });
    (queue.ready[0]!.payload as { assetIds: unknown }).assetIds = null;
    queue.ready[0]!.attempt = RETRY_LIMIT;
    await queue.drain();
    expect([(await reload(broken)).status, settled]).toEqual(["failed", [broken.id]]);

    // Speech is down until the retries run out.
    const silent = await imported(null, { audio: true });
    await ai.with({ speech_to_text: new Unavailable() }, async () => {
      await enqueueProcessing(silent.id, { mode: "quiet" });
      await queue.drain({ retry: true });
    });
    expect([(await reload(silent)).status, settled]).toEqual(["failed", [broken.id, silent.id]]);
    stop();
  });

  test("a chain that was replaced does not fire", async () => {
    const settled: number[] = [];
    const stop = onChainSettled((id) => settled.push(id));
    const entry = await imported("One.");
    await enqueueProcessing(entry.id, { mode: "quiet" });
    await process(entry);
    stop();
    expect(settled).toEqual([entry.id]);
  });
});

describe("full entries, and jobs from before there were modes", () => {
  test("a full entry runs every pass, and is not split again for having had no model", async () => {
    const entry = await imported(LONG, { mode: "full", on: today() });
    const llm = new RoutedLlm({ segment: () => ({ moments: [{ first_sentence: 1, last_sentence: 5, label: "All" }] }) });
    await process(entry); // no model configured
    expect((await runsOf(entry, "segment"))[0]!.output).not.toHaveProperty("without_model");
    expect(queue.ran).toEqual([QUEUES.normalize, QUEUES.segment, QUEUES.extract, QUEUES.resolve, QUEUES.connect, QUEUES.propose]);
    await ai.with({ llm }, () => process(entry));
    expect(llm.count("segment")).toBe(0);
    expect((await entryDetail(await reload(entry))).ai).toBe("full");
  });

  test("a job without a mode is a full one", async () => {
    const entry = await imported("Buy a new tent.", { mode: "full", on: today() });
    const llm = new RoutedLlm({ extraction: extracting({ tent: { items: [intention("Buy a new tent", "Buy a new tent.", "need")] } }) });
    await ai.with({ llm }, async () => {
      await enqueueProcessing(entry.id);
      delete (queue.ready[0]!.payload as { mode?: string }).mode;
      await performJobs();
    });
    expect((await reload(entry)).status).toBe("ready");
    expect((await suggestions()).map((row) => row.kind)).toEqual(["task"]);
  });

  test("pictures of a full entry are still read", async () => {
    const entry = await imported(null, { mode: "full", photo: true });
    await ai.with({ vision: new FakeVision("Dear diary.") }, () => process(entry));
    expect((await currentTranscriptOf(await firstAsset(entry))).text).toBe("Dear diary.");
  });

  test("a corrected transcript of a quiet entry stays quiet", async () => {
    const entry = await imported("Buy a tent.", { on: today() });
    const llm = new RoutedLlm({ extraction: extracting({ boat: { items: [intention("Buy a boat", "Buy a boat.", "need")] } }) });
    await ai.with({ llm }, async () => {
      await process(entry, { mode: "quiet" });
      await correctTranscript(await currentTranscriptOf(await firstAsset(entry)), "Buy a boat.");
      await process(entry, { trigger: "correction", force: ["extract", "propose"] });
    });
    expect(await db().selectFrom("extracted_items").select("text").where("active", "=", true).execute()).toEqual([{ text: "Buy a boat" }]);
    expect(await suggestions()).toEqual([]);
  });
});

describe("batch work gives way", () => {
  test("a background chain runs after one just captured, all the way along", async () => {
    const order: number[] = [];
    const watched = new MemoryQueue();
    await watched.work(Object.fromEntries(Object.entries(pipelineHandlers()).map(([name, handler]) => [name, async (payload: { entryId: number }, meta: Parameters<typeof handler>[1]) => {
      order.push(payload.entryId);
      await handler(payload, meta);
    }])));
    setQueue(watched);
    const [old, fresh] = [await imported("Old."), await imported("New.", { mode: "full" })];
    await enqueueProcessing(old.id, { background: true });
    await watched.drainOne(); // under way already
    await enqueueProcessing(fresh.id);
    await watched.drain();
    expect(order).toEqual([old.id, ...Array(6).fill(fresh.id), old.id, old.id]);
  });

  test("an edit by hand of an imported entry is not background work", async () => {
    const [old, edited] = [await imported("Old."), await imported("Edited.")];
    await enqueueProcessing(old.id, { background: true });
    await enqueueProcessing(edited.id, { trigger: "correction" });
    await queue.drainOne();
    expect(queue.ready.map((job) => (job.payload as { entryId: number }).entryId)).toEqual([old.id, edited.id]);
  });

  test("the real queue takes background jobs last, and keeps a worker free of them", async () => {
    const name = "pipeline.test-priority";
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const until = async (done: () => boolean) => { for (let n = 0; n < 500 && !done(); n++) await wait(20); };
    let boss = new PgBossQueue(config().databaseUrl, { concurrency: 1, pollingIntervalSeconds: 1 });
    const ran: string[] = [];
    try {
      await boss.send(name, { n: "old" }, { background: true });
      await boss.send(name, { n: "new" });
      await boss.work({ [name]: async ({ n }) => void ran.push(n) });
      await until(() => ran.length === 2);
      expect(ran).toEqual(["new", "old"]);
      await boss.stop();

      boss = new PgBossQueue(config().databaseUrl, { concurrency: 2, pollingIntervalSeconds: 1 });
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      const started: string[] = [];
      await boss.work({ [name]: async ({ n }) => { started.push(n); if (n !== "fresh") await held; } });
      await boss.send(name, { n: "one" }, { background: true });
      await boss.send(name, { n: "two" }, { background: true });
      await until(() => started.length > 0);
      await wait(2500); // two polls: the free worker has looked, and left the second one
      expect(started).toEqual(["one"]);
      await boss.send(name, { n: "fresh" });
      await until(() => started.includes("fresh"));
      expect(started).toEqual(["one", "fresh"]);
      release();
      await until(() => started.length === 3);
      expect(started).toEqual(["one", "fresh", "two"]);
    } finally {
      await boss.stop();
      await db().deleteFrom("pgboss.job" as never).where("name" as never, "=", name as never).execute();
    }
  });

  test("an import's jobs may run for hours", () => {
    expect(expireInSeconds("imports.save")).toBe(3 * 3600);
    expect(expireInSeconds("pipeline.extract")).toBe(3600);
  });
});
