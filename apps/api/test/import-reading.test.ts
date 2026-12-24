import type { EntryAiMode, JournalImport } from "@second-self/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AiError, TransientError, ai, type Completion } from "../src/ai";
import { db } from "../src/db";
import type { EntryRow } from "../src/db/schema";
import { estimateEntries, estimateImport } from "../src/imports/estimate";
import { FEED_JOB, SHEETS_JOB, feed, pauseReading, readingOf, startReading } from "../src/imports/reading";
import { QUEUES, enqueueProcessing, setQueue } from "../src/pipeline";
import { MemoryQueue } from "../src/pipeline/queue";
import { sweepStuckEntries } from "../src/pipeline/sweep";
import { FakeEmbedding, FakeSpeech } from "./support/fake-ai";
import { RoutedLlm, extracting, intention, mention, type Handlers } from "./support/fake-extraction";
import { Client, activeMoments, addAsset, attachFile, client, createOwner, performJobs, process as run, reload, runsOf, today } from "./support/helpers";
import { mediaFiles } from "./support/media-files";
import { queue } from "./support/setup";

// Reading an import's entries with AI, which spends money: the limit, the
// stops, what is never paid for twice, and what must never come of it.

const LONG =
  "We took the early boat out to the island and walked along the cliffs until the rain came in from the west. " +
  "In the evening we cooked fish on the beach. Everyone was tired, and nobody wanted to be the first to go to bed that night. " +
  "Next summer I want to learn to sail.";
const byHalves = () => ({ moments: [{ first_sentence: 1, last_sentence: 2, label: "The island" }, { first_sentence: 3, last_sentence: 4, label: "The beach" }] });

/** A language model with a real model's name, so it has a price on file, and a cost of the test's own for each call. */
class PricedLlm extends RoutedLlm {
  spent = 0;
  /** Run as each call is made, before it is answered. */
  onCall: (name: string) => unknown = () => undefined;
  constructor(handlers: Handlers = {}, public usd: number | null = 0.003) {
    super({ segment: byHalves, ...handlers }, "claude-sonnet-5-5");
  }
  override async json(request: Parameters<RoutedLlm["json"]>[0]): Promise<Completion> {
    await this.onCall(request.name ?? "segment");
    const answer = await super.json(request);
    this.spent += this.usd ?? 0;
    return { ...answer, cost_usd: this.usd };
  }
}

interface Item { body?: string; on?: string; mode?: EntryAiMode; audio?: boolean; status?: "saved" | "skipped" }

/** An import whose entries are saved, as the save job leaves them. */
async function saved(items: Item[], values: { status?: "saved" | "scanned"; undone_at?: Date } = {}): Promise<{ id: number; entries: EntryRow[] }> {
  const row = await db().insertInto("imports").values({ filename: "journal.zip", source: "day_one", status: "saved", ...values }).returningAll().executeTakeFirstOrThrow();
  const entries: EntryRow[] = [];
  for (const [position, item] of items.entries()) {
    const entry = await db().insertInto("entries").values({ kind: "text", origin: "imported", occurred_on: item.on ?? `2019-06-${String(position + 1).padStart(2, "0")}`, ai_mode: item.mode ?? "off" }).returningAll().executeTakeFirstOrThrow();
    if (item.body !== undefined) await addAsset(entry, { kind: "text", body: item.body });
    if (item.audio) await attachFile(await addAsset(entry, { kind: "audio", position: 1 }), mediaFiles.tone(), "audio/mp4");
    await db().insertInto("import_items").values({ import_id: row.id, position, uid: `dayone:${row.id}-${position}`, status: item.status ?? "saved", entry_id: entry.id }).execute();
    entries.push(await run(entry));
  }
  queue.clear();
  return { id: row.id, entries };
}

const items = async (id: number) => (await db().selectFrom("import_items").select(["entry_id", "read_status"]).where("import_id", "=", id).orderBy("position").execute()).map((item) => item.read_status);
const importRow = (id: number) => db().selectFrom("imports").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
const paid = async () => Number((await db().selectFrom("pipeline_runs").select((eb) => eb.fn.sum<string>("cost_usd").as("usd")).executeTakeFirstOrThrow()).usd ?? 0);
const suggestionCount = async () => (await db().selectFrom("suggestions").select("id").execute()).length;
/** Runs jobs until `done`, one at a time. */
async function until(done: () => Promise<boolean> | boolean): Promise<void> {
  for (let n = 0; n < 200 && !(await done()); n++) await queue.drainOne();
}

let llm: PricedLlm;
beforeEach(() => {
  llm = new PricedLlm();
  ai.override({ llm });
});
afterEach(() => vi.restoreAllMocks());

describe("reading what was asked for", () => {
  test("newest first, at most three at a time, only the years chosen, and then it is done", async () => {
    const { id, entries } = await saved([{ body: "One." }, { body: "Two." }, { body: "Three." }, { body: "Four." }, { body: "Five." }, { body: "Another year.", on: "2018-01-01" }]);
    await startReading(id, [2019], 1);
    await queue.drainOne(); // the feed
    expect(await items(id)).toEqual(["waiting", "waiting", "reading", "reading", "reading", null]);
    expect(queue.ready.map((job) => [(job.payload as { entryId: number }).entryId, job.background])).toEqual([entries[4], entries[3], entries[2]].map((entry) => [entry!.id, true]));

    let most = 0;
    await until(async () => {
      most = Math.max(most, (await items(id)).filter((status) => status === "reading").length);
      return queue.ready.length === 0;
    });
    expect(most).toBe(3);
    expect(await items(id)).toEqual([...Array(5).fill("read"), null]);
    expect(await readingOf(id)).toEqual({ state: "done", detail: null, of: 5, read: 5, failed: 0, limit_usd: 1, spent_usd: 0.015 });
    expect(llm.count("extraction")).toBe(5);
    expect((await reload(entries[0]!)).ai_mode).toBe("quiet");
    expect((await reload(entries[5]!)).ai_mode).toBe("off");

    // Another year is another request: its own count, and its own spending.
    await startReading(id, [2018], 0.5);
    await performJobs();
    expect(await readingOf(id)).toMatchObject({ state: "done", of: 1, read: 1, limit_usd: 0.5, spent_usd: 0.003 });
  });

  test("two feeds at once claim each entry once", async () => {
    const { id } = await saved(Array.from({ length: 6 }, (_, n) => ({ body: `Day ${n}.` })));
    await startReading(id, [2019], 1);
    queue.clear();
    await Promise.all([feed(id), feed(id), feed(id)]);
    expect((await items(id)).filter((status) => status === "reading")).toHaveLength(3);
    const chains = queue.ready.filter((job) => job.name === QUEUES.normalize).map((job) => (job.payload as { entryId: number }).entryId);
    expect([chains.length, new Set(chains).size]).toEqual([3, 3]);
    await performJobs();
    await feed(id);
    await performJobs();
    expect(await items(id)).toEqual(Array(6).fill("read"));
    expect(llm.count("extraction")).toBe(6);
  });

  test("only the import's own saved entries that models may read at all, never one of yours", async () => {
    const { id, entries } = await saved([{ body: "Imported." }, { body: "Mine.", mode: "full" }, { body: "Was here already.", status: "skipped" }]);
    llm.calls = [];
    await startReading(id, [2019], 1);
    await performJobs();
    expect(await items(id)).toEqual(["read", null, null]);
    expect(llm.calls).toHaveLength(1);
    expect((await reload(entries[1]!)).ai_mode).toBe("full");
  });

  test("a plan in an old entry makes no suggestion, no question and no tick", async () => {
    const said = "Today I want to stretch every morning, and I called Katharine.";
    await db().insertInto("entities").values({ kind: "person", name: "Katherine", aliases: "[]" }).execute();
    await db().insertInto("tracks").values({ kind: "daily", title: "Stretch", started_on: "2019-01-01" }).execute();
    llm.handlers.extraction = extracting({ stretch: { mentions: [mention("Katharine", "person", { name: "Katharine" })], items: [intention("Stretch every morning", "I want to stretch every morning", "need")] } });
    const { id } = await saved([{ body: said, on: today() }]);
    await startReading(id, [Number(today().slice(0, 4))], 1);
    await performJobs();
    expect(await items(id)).toEqual(["read"]);
    expect(await suggestionCount()).toBe(0);
    expect(await db().selectFrom("track_days").selectAll().execute()).toEqual([]);
    expect(await db().selectFrom("extracted_items").select("id").execute()).toHaveLength(1);
    expect(llm.count("done_match")).toBe(0);
  });

  test("an entry of only pictures has nothing to read, and does not count as failed", async () => {
    const { id } = await saved([{}]);
    await startReading(id, [2019], 1);
    await performJobs();
    expect(await readingOf(id)).toMatchObject({ state: "done", read: 1, failed: 0 });
  });
});

describe("the limit", () => {
  test("is waited on while some are under way, and pauses only when none are", async () => {
    const { id, entries } = await saved([{ body: "One." }, { body: "Two." }, { body: "Three." }, { body: "Four." }]);
    const each = (await estimateEntries([entries[0]!.id])).usd.get(entries[0]!.id)!;
    llm.usd = each; // they cost all they were expected to
    await startReading(id, [2019], each * 2.5);
    await feed(id);
    expect(await items(id)).toEqual(["waiting", "waiting", "reading", "reading"]);
    await feed(id);
    expect((await importRow(id)).read_state).toBe("reading"); // two under way: it waits
    expect((await readingOf(id))!.detail).toBeNull();

    await performJobs();
    expect(await items(id)).toEqual(["waiting", "waiting", "read", "read"]);
    const reading = (await readingOf(id))!;
    expect(reading.state).toBe("paused");
    expect(reading.detail).toMatch(/^The next entry may cost about \$0\.\d\d, more than is left of the \$0\.\d\d limit\.$/);
    expect(await paid()).toBeLessThanOrEqual(each * 2.5);

    // One that costs less than expected leaves room for the next.
    llm.usd = 0.0001;
    await startReading(id, [2019], each * 1.2);
    await performJobs();
    expect(await items(id)).toEqual(Array(4).fill("read"));
  });

  test("is never passed by more than the calls in flight, however much more they cost than expected", async () => {
    const { id } = await saved(Array.from({ length: 5 }, (_, n) => ({ body: `${LONG} It was day ${n}.` })));
    llm.usd = 0.1;
    let flying = 0;
    let most = 0;
    llm.onCall = async () => {
      most = Math.max(most, ++flying);
      await new Promise((resolve) => setTimeout(resolve, 20));
      flying--;
    };
    await startReading(id, [2019], 0.25);
    for (let n = 0; n < 100 && queue.ready.length > 0; n++) await Promise.all([queue.drainOne(), queue.drainOne(), queue.drainOne()]);
    expect(most).toBeGreaterThan(1);
    expect(llm.spent).toBeGreaterThanOrEqual(0.25);
    expect(llm.spent).toBeLessThan(0.25 + 3 * 0.1);
    expect(await readingOf(id)).toMatchObject({ state: "paused", detail: "The limit of $0.25 for reading these entries is reached." });
    expect((await readingOf(id))!.spent_usd).toBeCloseTo(llm.spent, 6);
  });

  test("counts what a pass has spent before it ends: a long entry stops between its own calls", async () => {
    // Three stretches of 24 moments: three calls in one extract pass.
    const { id } = await saved([{ body: Array.from({ length: 70 }, (_, n) => `Moment number ${n}.`).join("\n\n") }]);
    llm.handlers.segment = () => { throw new AiError("no"); };
    await startReading(id, [2019], 1.5);
    llm.usd = 0.9;
    await performJobs();
    expect(llm.calls.map((call) => call.name)).toEqual(["segment", "extraction", "extraction"]);
    expect(await items(id)).toEqual(["waiting"]);
    expect((await readingOf(id))!.spent_usd).toBeCloseTo(1.8, 6);
  });

  test("reached mid-entry: the entry waits again, and a new limit carries on without paying twice", async () => {
    const { id, entries } = await saved([{ body: LONG }, { body: "An older one.", on: "2019-01-01" }]);
    llm.usd = 0.2;
    await startReading(id, [2019], 0.15);
    await until(async () => queue.ready.length === 0);
    // Splitting it cost more than the whole limit; reading it was not begun. The older one was stopped too.
    expect(llm.calls.map((call) => call.name)).toEqual(["segment"]);
    expect(await items(id)).toEqual(["waiting", "waiting"]);
    expect(await readingOf(id)).toMatchObject({ state: "paused", detail: "The limit of $0.15 for reading these entries is reached.", of: 2, read: 0, failed: 0, spent_usd: 0.2 });
    expect((await reload(entries[0]!)).status_detail).toBe("Paused: the limit of $0.15 for reading these entries is reached.");

    llm.usd = 0.01;
    await startReading(id, [2019], 1);
    expect((await readingOf(id))!.spent_usd).toBe(0); // the limit is for this request alone
    await performJobs();
    expect([llm.count("segment"), llm.count("extraction")]).toEqual([1, 2]);
    expect(await items(id)).toEqual(["read", "read"]);
    expect((await readingOf(id))!.spent_usd).toBeCloseTo(0.02, 6);
    expect((await activeMoments(entries[0]!)).map((moment) => moment.label)).toEqual(["The island", "The beach"]);
  });

  test("reached while asking who someone is: nobody is guessed, and it is asked on the next go", async () => {
    await db().insertInto("entities").values({ kind: "person", name: "Katherine", aliases: "[]" }).execute();
    llm.handlers.extraction = extracting({ Katharine: { mentions: [mention("Katharine", "person", { name: "Katharine" })] } });
    llm.usd = 0.2;
    const { id, entries } = await saved([{ body: "Had lunch with Katharine." }]);
    await startReading(id, [2019], 0.15);
    await performJobs();
    expect(llm.calls.map((call) => call.name)).toEqual(["extraction"]);
    expect(await items(id)).toEqual(["waiting"]);
    expect(await db().selectFrom("mentions").select("id").execute()).toEqual([]);
    await startReading(id, [2019], 1);
    await performJobs();
    expect([llm.count("extraction"), llm.count("resolution")]).toEqual([1, 1]);
    expect(await items(id)).toEqual(["read"]);
    expect((await runsOf(entries[0]!, "resolve")).map((one) => one.status)).toEqual(["failed", "succeeded"]);
  });

  test("an entry that alone may cost more than the limit is not begun", async () => {
    const { id } = await saved([{ body: LONG }]);
    await startReading(id, [2019], 0.001);
    await performJobs();
    expect(llm.calls).toEqual([]);
    expect((await readingOf(id))!.state).toBe("paused");
    expect(await items(id)).toEqual(["waiting"]);
  });

  test("an edit of yours to an entry already read is neither stopped by the limit nor counted against it", async () => {
    const { id, entries } = await saved([{ body: "One." }]);
    await startReading(id, [2019], 1);
    await performJobs();
    await db().updateTable("imports").set({ read_state: "reading", read_limit_usd: 0.001 }).where("id", "=", id).execute();
    await run(entries[0]!, { trigger: "correction", force: ["extract"] });
    expect(llm.count("extraction")).toBe(2);
    expect((await readingOf(id))!.spent_usd).toBe(0.003);
  });
});

describe("the month's budget", () => {
  test("is shared: it stops a reading, which then says so", async () => {
    process.env.AI_MONTHLY_LIMIT_USD = "1";
    const { id } = await saved([{ body: LONG }]);
    await startReading(id, [2019], 1);
    llm.usd = 1.5;
    await performJobs();
    expect(llm.calls).toHaveLength(1);
    expect(await items(id)).toEqual(["waiting"]);
    expect(await readingOf(id)).toMatchObject({ state: "paused", detail: "This month's model budget of $1 is used up. Raise AI_MONTHLY_LIMIT_USD or wait until next month." });
  });

  test("used up before the next is claimed: nothing is started", async () => {
    const { id } = await saved([{ body: "One." }]);
    await startReading(id, [2019], 1);
    process.env.AI_MONTHLY_LIMIT_USD = "0.000001";
    await db().updateTable("pipeline_runs").set({ cost_usd: 1 }).execute();
    await performJobs();
    expect(llm.calls).toEqual([]);
    expect(await items(id)).toEqual(["waiting"]);
    expect((await readingOf(id))!.detail).toMatch(/^This month's model budget/);
  });
});

describe("a price that is not known", () => {
  test("pauses the reading as soon as a call comes back without one", async () => {
    const { id } = await saved(Array.from({ length: 5 }, (_, n) => ({ body: `Day ${n}.` })));
    llm.usd = null;
    await startReading(id, [2019], 1);
    await performJobs();
    expect(llm.calls).toHaveLength(1); // the two others under way were stopped before theirs
    expect(await readingOf(id)).toMatchObject({ state: "paused", detail: "A model answered without a known price, so the limit can't be kept.", read: 1 });
    // With prices back, a new request carries on.
    llm.usd = 0.001;
    await startReading(id, [2019], 1);
    await performJobs();
    expect(await items(id)).toEqual(Array(5).fill("read"));
  });

  test("also when only an embedding inside another pass had none", async () => {
    const { id } = await saved([{ body: "Dana came." }, { body: "Two." }, { body: "Three." }, { body: "Four." }]);
    llm.handlers.extraction = extracting({ Dana: { mentions: [mention("Dana", "person", { name: "Dana" })] } });
    const embedding = Object.assign(new FakeEmbedding(), { model: "text-embedding-3-small" });
    const embed = embedding.embed.bind(embedding);
    // Moments are priced; the names embedded as links are made are not.
    embedding.embed = async (texts, options) => ({ ...(await embed(texts, options)), cost_usd: texts.some((text) => text === "Dana") ? null : 0.0001 });
    await db().updateTable("entries").set({ occurred_on: "2019-12-31" }).where("id", "=", (await db().selectFrom("import_items").select("entry_id").where("import_id", "=", id).orderBy("position").executeTakeFirstOrThrow()).entry_id!).execute();
    await ai.with({ embedding }, async () => {
      await startReading(id, [2019], 1);
      await performJobs();
    });
    expect(await readingOf(id)).toMatchObject({ state: "paused", detail: "A model answered without a known price, so the limit can't be kept." });
  });

  test("when no price is on file, reading is refused with the reason", async () => {
    const { id } = await saved([{ body: "One." }]);
    await expect(ai.with({ llm: new RoutedLlm() }, () => startReading(id, [2019], 1))).rejects.toThrow("The price of fake-llm isn't on file, so spending on it can't be limited.");
    expect((await importRow(id)).read_state).toBeNull();
  });
});

describe("a process that dies", () => {
  test("after claiming and before the chain starts: the next feed starts it", async () => {
    const { id, entries } = await saved([{ body: "One." }, { body: "Two." }]);
    await startReading(id, [2019], 1);
    // The process goes away between the claim's commit and the chain.
    await db().updateTable("import_items").set({ read_status: "reading", read_estimate_usd: 0.01 }).where("import_id", "=", id).execute();
    await db().updateTable("entries").set({ status: "saved", updated_at: new Date(Date.now() - 5 * 60_000) }).execute();
    await db().updateTable("entries").set({ ai_mode: "quiet" }).where("id", "=", entries[1]!.id).execute(); // tried once before
    queue.clear();
    await sweepStuckEntries();
    expect(queue.ready.map((job) => job.name)).toEqual([FEED_JOB]);
    await performJobs();
    expect(await items(id)).toEqual(["read", "read"]);
    expect(llm.count("extraction")).toBe(2);
    expect((await readingOf(id))!.state).toBe("done");
  });

  test("after a chain settled and before the feed was told: the sweep feeds it, also one paused by hand", async () => {
    const { id } = await saved([{ body: "One." }]);
    await startReading(id, [2019], 1);
    await until(() => queue.ran.includes(QUEUES.propose));
    queue.clear();
    await pauseReading(id, "You paused it.");
    expect(await items(id)).toEqual(["reading"]);
    await sweepStuckEntries();
    await performJobs();
    expect(await items(id)).toEqual(["read"]);
    // Nothing is left to carry on with, so it doesn't stay paused.
    expect((await readingOf(id))!.state).toBe("done");
  });

  test("a queue that takes nothing leaves the claimed ones waiting, and the job is tried again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { id } = await saved([{ body: "One." }]);
    await startReading(id, [2019], 1);
    const broken = new MemoryQueue();
    broken.send = async () => { throw new Error("no queue"); };
    setQueue(broken);
    await expect(feed(id)).rejects.toThrow("no queue");
    expect(await items(id)).toEqual(["waiting"]);
    setQueue(queue);
    await performJobs();
    expect(await items(id)).toEqual(["read"]);
  });
});

describe("an entry that cannot be read", () => {
  test("is failed, the rest go on, and it may be asked for again without paying for what was done", async () => {
    const { id } = await saved([{ body: LONG }, { body: "Fine.", on: "2019-01-01" }]);
    llm.handlers.extraction = (input) => { if (input.includes("island")) throw new AiError("The model refused"); return { extractions: [] }; };
    await startReading(id, [2019], 1);
    await performJobs();
    expect(await items(id)).toEqual(["failed", "read"]);
    expect(await readingOf(id)).toMatchObject({ state: "done", of: 2, read: 1, failed: 1 });
    expect((await estimateImport(id)).years).toMatchObject([{ year: 2019, entries: 1 }]);

    delete llm.handlers.extraction;
    await startReading(id, [2019], 1);
    await performJobs();
    expect(await readingOf(id)).toMatchObject({ state: "done", of: 1, read: 1, failed: 0 });
    expect(llm.count("segment")).toBe(1);
  });

  test("a recording is transcribed and read; one that cannot be heard does not hide the text beside it", async () => {
    const { id, entries } = await saved([{ body: "One.", audio: true }, { audio: true }]);
    const speech = Object.assign(new FakeSpeech([{ text: "Waves and wind.", start_ms: 0, end_ms: 1500, confidence: 0.9 }]), { model: "whisper-1" });
    const heard = speech.transcribe.bind(speech);
    speech.transcribe = async () => { if (speech.calls === 0) { speech.calls++; throw new AiError("No speech"); } return heard(); };
    await ai.with({ speech_to_text: speech }, async () => {
      await startReading(id, [2019], 1);
      await performJobs();
    });
    // The newest, a recording alone, could not be heard: it has nothing read in it. The other has text and speech.
    expect(await items(id)).toEqual(["read", "failed"]);
    expect((await activeMoments(entries[0]!)).map((moment) => moment.text)).toEqual(["One.", "Waves and wind."]);
  });
});

describe("the sheets", () => {
  const people = (count: number, prefix = "Person") => Array.from({ length: count }, (_, n) => `${prefix}${String.fromCharCode(65 + (n % 26))}${"xyz"[Math.floor(n / 26)]!}`);
  const naming = (names: string[]) => extracting(Object.fromEntries(names.map((name) => [name, { mentions: [mention(name, "project", { name })] }])));

  test("are written once, after the last entry is read, by the fewest calls", async () => {
    llm.handlers.extraction = naming(["Atlas", "Borealis", "Cygnus"]);
    const { id } = await saved([{ body: "Atlas." }, { body: "Atlas, Borealis, Cygnus." }, { body: "Borealis, Atlas." }]);
    await startReading(id, [2019], 1);
    await until(() => queue.ready.some((job) => job.name === SHEETS_JOB));
    expect([llm.count("extraction"), llm.count("summaries"), (await importRow(id)).read_state]).toEqual([3, 0, "reading"]);
    await performJobs();
    expect(llm.count("summaries")).toBe(1);
    expect((await db().selectFrom("entities").select("summary").execute()).every((entity) => entity.summary)).toBe(true);
    expect((await readingOf(id))!.state).toBe("done");
    await feed(id);
    await performJobs();
    expect(llm.count("summaries")).toBe(1);
  });

  test("end when the model leaves one out, which is asked about once", async () => {
    const all = people(14);
    llm.handlers.extraction = naming(all);
    const omitted = [all[0]!, all[1]!];
    llm.handlers.summaries = (input) => ({ summaries: [...input.matchAll(/^Entity (\d+): (\S+)/gm)].filter((found) => !omitted.includes(found[2]!)).map((found) => ({ entity_id: Number(found[1]), summary: "A project." })) });
    const { id } = await saved([{ body: all.join(", ") }, { body: `${omitted.join(", ")} again.` }, { body: `${all[0]} once more.` }]);
    await startReading(id, [2019], 1);
    await performJobs();
    expect(llm.count("summaries")).toBe(2); // 14 people, 12 a call: two calls and no third for those left out
    expect((await readingOf(id))!.state).toBe("done");
    expect((await db().selectFrom("entities").select("id").where("summary", "is", null).execute())).toHaveLength(2);
  });

  test("end the reading when the limit stops them, and say what is missing", async () => {
    llm.handlers.extraction = naming(["Atlas", "Borealis"]);
    const { id } = await saved([{ body: "Atlas." }, { body: "Borealis." }]);
    await startReading(id, [2019], 1);
    await until(() => queue.ready.some((job) => job.name === SHEETS_JOB));
    llm.usd = 1;
    await performJobs();
    expect(llm.count("summaries")).toBe(1);
    expect(await readingOf(id)).toMatchObject({ state: "done", detail: expect.stringMatching(/^Some summaries .* weren't written/), of: 2, read: 2 });
    await expect(startReading(id, [2019], 1)).rejects.toThrow("There is nothing left to read in those years.");
  });

  test("end the reading when it is paused with only them left", async () => {
    llm.handlers.extraction = naming(["Atlas"]);
    const { id } = await saved([{ body: "Atlas." }]);
    await startReading(id, [2019], 1);
    await until(() => queue.ready.some((job) => job.name === SHEETS_JOB));
    await pauseReading(id, "You paused it.");
    await performJobs();
    expect(llm.count("summaries")).toBe(0);
    expect(await readingOf(id)).toMatchObject({ state: "done", detail: expect.stringMatching(/^Some summaries/) });
  });

  test("an outage is tried again and then said", async () => {
    llm.handlers.extraction = naming(["Atlas", "Borealis"]);
    const { id } = await saved([{ body: "Atlas." }, { body: "Borealis." }]);
    await startReading(id, [2019], 1);
    await until(() => queue.ready.some((job) => job.name === SHEETS_JOB));
    llm.handlers.summaries = () => { throw new TransientError("down"); };
    await queue.drain({ retry: true });
    expect(await readingOf(id)).toMatchObject({ state: "done", detail: expect.stringMatching(/^Some summaries/) });
  });

  test("two jobs at once write each once", async () => {
    llm.handlers.extraction = naming(["Atlas", "Borealis"]);
    const { id } = await saved([{ body: "Atlas." }, { body: "Borealis." }]);
    await startReading(id, [2019], 1);
    await until(() => queue.ready.some((job) => job.name === SHEETS_JOB));
    await queue.send(SHEETS_JOB, { importId: id });
    llm.onCall = () => new Promise((resolve) => setTimeout(resolve, 400));
    await Promise.all([queue.drainOne(), queue.drainOne()]);
    expect(queue.errors).toEqual([]);
    expect(llm.count("summaries")).toBe(2);
    expect((await readingOf(id))!.state).toBe("done");
  });
});

describe("asking for it over the API", () => {
  let api: Client;
  beforeEach(async () => {
    api = await client();
    await api.signIn(await createOwner());
  });
  const read = (id: number, body: object = { years: [2019], limit_usd: 1 }) => api.post<{ import: JournalImport; message?: string }>(`/api/imports/${id}/read`, body);

  test("starts, pauses, lets those under way finish, and carries on", async () => {
    const { id } = await saved(Array.from({ length: 5 }, (_, n) => ({ body: `Day ${n}.` })));
    const started = await read(id);
    expect(started.status).toBe(202);
    expect(started.json.import.reading).toEqual({ state: "reading", detail: null, of: 5, read: 0, failed: 0, limit_usd: 1, spent_usd: 0 });
    await queue.drainOne();
    expect((await read(id)).status).toBe(409);

    const paused = await api.post(`/api/imports/${id}/read/pause`);
    expect([paused.status, paused.json.import.reading.state, paused.json.import.reading.detail]).toEqual([200, "paused", "You paused it."]);
    await performJobs();
    expect((await readingOf(id))).toMatchObject({ state: "paused", detail: "You paused it.", of: 5, read: 3 });
    expect(llm.count("extraction")).toBe(3);

    expect((await read(id)).status).toBe(202);
    await performJobs();
    expect(await readingOf(id)).toMatchObject({ state: "done", of: 2, read: 2 });
    expect((await api.get(`/api/imports/${id}/estimate`)).json).toMatchObject({ years: [], available: true });
  });

  const tryAgain = async (entry: EntryRow) => {
    expect((await api.post(`/api/entries/${entry.id}/reprocess`)).status).toBe(202);
    await performJobs();
  };

  test("trying an entry again that the limit stopped spends nothing: it stops again and says so", async () => {
    const { id, entries } = await saved([{ body: LONG }]);
    llm.usd = 0.2;
    await read(id, { years: [2019], limit_usd: 0.15 });
    await performJobs();
    expect(await items(id)).toEqual(["waiting"]);
    await tryAgain(entries[0]!);
    expect(llm.calls.map((call) => call.name)).toEqual(["segment"]);
    expect((await readingOf(id))!.spent_usd).toBeCloseTo(0.2, 6);
    expect(await reload(entries[0]!)).toMatchObject({ status: "failed", status_detail: "Paused: the limit of $0.15 for reading these entries is reached." });
  });

  test("nor does trying again one that could not be read, once the limit is reached", async () => {
    const { id, entries } = await saved([{ body: LONG }]);
    llm.usd = 0.2;
    llm.handlers.extraction = () => { throw new AiError("The model refused"); };
    await read(id, { years: [2019], limit_usd: 1 });
    await performJobs();
    expect(await items(id)).toEqual(["failed"]);
    await db().updateTable("imports").set({ read_limit_usd: 0.15 }).where("id", "=", id).execute();
    const calls = llm.calls.length;
    await tryAgain(entries[0]!);
    expect(llm.calls).toHaveLength(calls);
    expect((await reload(entries[0]!)).status_detail).toBe("Paused: the limit of $0.15 for reading these entries is reached.");
  });

  test("one read by trying it again is not paid for a second time by a later request", async () => {
    const { id, entries } = await saved([{ body: LONG }]);
    llm.handlers.extraction = () => { throw new AiError("The model refused"); };
    await read(id);
    await performJobs();
    expect(await items(id)).toEqual(["failed"]);
    delete llm.handlers.extraction;
    await tryAgain(entries[0]!);
    expect((await reload(entries[0]!)).status).toBe("ready");
    const calls = llm.calls.length;
    const usd = await paid();
    await read(id);
    await performJobs();
    expect([llm.calls.length, await paid()]).toEqual([calls, usd]);
    expect(await items(id)).toEqual(["read"]);
  });

  test("refuses with a sentence what it cannot do", async () => {
    const { id } = await saved([{ body: "One." }]);
    process.env.AI_MONTHLY_LIMIT_USD = "2";
    await db().updateTable("pipeline_runs").set({ cost_usd: 0.254 }).execute(); // two runs: $0.508 of it spent
    const over = await read(id, { years: [2019], limit_usd: 1.5 });
    expect([over.status, over.json.message]).toEqual([422, "Only $1.49 is left of this month's model budget. Choose a limit within it."]);
    expect((await read(id, { years: [], limit_usd: 1 })).json.message).toBe("Choose at least one year.");
    expect((await read(id, { years: [2019], limit_usd: 0 })).json.message).toBe("The limit is an amount in dollars, above 0 and at most 1000.");
    expect((await read(id, { years: [2001], limit_usd: 1 })).json.message).toBe("There is nothing left to read in those years.");
    expect((await read(999)).status).toBe(404);
    expect((await api.post("/api/imports/999/read/pause")).status).toBe(404);
    expect((await read((await saved([{ body: "One." }], { status: "scanned" })).id)).status).toBe(409);
    expect((await read((await saved([{ body: "One." }], { undone_at: new Date() })).id)).status).toBe(409);
    expect(queue.ready).toEqual([]);
  });

  test("an import undone meanwhile starts nothing more, and those archived are not read", async () => {
    const { id, entries } = await saved([{ body: "One." }, { body: "Two." }]);
    await read(id);
    await db().updateTable("imports").set({ undone_at: new Date() }).where("id", "=", id).execute();
    await performJobs();
    expect([llm.calls, await items(id)]).toEqual([[], ["waiting", "waiting"]]);
    expect((await importRow(id)).read_state).toBe("paused");

    await db().updateTable("imports").set({ undone_at: null }).where("id", "=", id).execute();
    await read(id);
    await db().updateTable("entries").set({ archived_at: new Date() }).where("id", "=", entries[0]!.id).execute();
    await performJobs();
    expect(await items(id)).toEqual([null, "read"]);
    expect(await readingOf(id)).toMatchObject({ state: "done", of: 1, read: 1 });
  });

  test("an edit while it is being read takes over, and the reading still counts it", async () => {
    const { id, entries } = await saved([{ body: "One." }]);
    await read(id);
    await queue.drainOne();
    await enqueueProcessing(entries[0]!.id, { trigger: "correction" });
    await performJobs();
    expect(await items(id)).toEqual(["read"]);
    expect(llm.count("extraction")).toBe(1);
    expect((await readingOf(id))!.state).toBe("done");
  });
});
