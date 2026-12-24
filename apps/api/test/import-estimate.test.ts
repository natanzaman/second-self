import { sql } from "kysely";
import { describe, expect, test } from "vitest";
import { ai } from "../src/ai";
import { db } from "../src/db";
import { REAL_RUNS, estimateEntries, estimateImport, tokensOf } from "../src/imports/estimate";
import { currentRulebook } from "../src/domain/rulebooks";
import { addAsset, attachFile } from "./support/helpers";
import { mediaFiles } from "./support/media-files";

// What reading an import would cost, said before anything is spent.

const LONG = Array.from({ length: 30 }, (_, n) => `This is sentence number ${n} of a long day by the sea.`).join(" ");
const FAKE_KEY = "fake-key-for-tests";

async function imported(rows: { body?: string; on: string; audio?: number; read?: "read" | "failed"; photo?: boolean }[]): Promise<{ id: number; entryIds: number[] }> {
  const { id } = await db().insertInto("imports").values({ filename: "journal.zip", status: "saved" }).returning("id").executeTakeFirstOrThrow();
  const entryIds: number[] = [];
  for (const [position, row] of rows.entries()) {
    const entry = await db().insertInto("entries").values({ kind: "text", origin: "imported", occurred_on: row.on, ai_mode: "off", status: "ready" }).returningAll().executeTakeFirstOrThrow();
    if (row.body !== undefined) await addAsset(entry, { kind: "text", body: row.body });
    if (row.photo) await addAsset(entry, { kind: "image" });
    if (row.audio) await db().updateTable("assets").set({ duration_ms: row.audio * 1000 }).where("id", "=", (await addAsset(entry, { kind: "audio" })).id).execute();
    await db().insertInto("import_items").values({ import_id: id, position, uid: `dayone:${position}`, status: "saved", entry_id: entry.id, read_status: row.read ?? null }).execute();
    entryIds.push(entry.id);
  }
  return { id, entryIds };
}

const useClaude = () => Object.assign(process.env, { SECOND_SELF_ANTHROPIC_API_KEY: FAKE_KEY, AI_LLM: "claude:claude-sonnet-5-5" });
const one = async (id: number) => (await estimateImport(id)).years[0]!.estimate_usd;

describe("an estimate", () => {
  test("goes by the year they are about, newest first, and leaves out what is read or archived", async () => {
    useClaude();
    const { id, entryIds } = await imported([{ body: "A.", on: "2018-02-01" }, { body: "B.", on: "2020-12-31" }, { body: "C.", on: "2020-01-01", read: "failed" }, { body: "D.", on: "2020-01-02", read: "read" }, { body: "E.", on: "2020-01-03" }]);
    await db().updateTable("entries").set({ archived_at: new Date() }).where("id", "=", entryIds[4]!).execute();
    const estimate = await estimateImport(id);
    expect(estimate.years.map(({ year, entries }) => [year, entries])).toEqual([[2020, 2], [2018, 1]]);
    expect(estimate).toMatchObject({ available: true, reason: null, month_left_usd: 25 });
    process.env.AI_MONTHLY_LIMIT_USD = "none";
    expect((await estimateImport(id)).month_left_usd).toBeNull();
  });

  test("follows the passes' own batching and prices", async () => {
    useClaude();
    Object.assign(process.env, { AI_LLM_RESOLVE: "none", AI_LLM_SUMMARY: "none", AI_LLM_SEGMENT: "claude:claude-haiku-5-5" });
    const { entryIds } = await imported([{ body: LONG, on: "2020-01-01" }, { body: "Short.", on: "2020-01-01" }]);
    const { usd } = await estimateEntries(entryIds);
    const extract = await currentRulebook("extract");
    const { EXTRACTION_SCHEMA_WITH_RECURRENCE } = await import("../src/ai/extraction-schemas");
    const fixed = tokensOf(extract.instructions) + tokensOf(JSON.stringify(EXTRACTION_SCHEMA_WITH_RECURRENCE));
    // Too short to split: one stretch of one moment, read by Sonnet.
    expect(usd.get(entryIds[1]!)).toBeCloseTo(1.3 * ((fixed + tokensOf("Short.") + 5) * 2e-6 + 280 * 1e-5), 5);
    const moments = Math.ceil(LONG.length / 350);
    const reading = (fixed + tokensOf(LONG) + 5 * moments) * 2e-6 + 280 * moments * 1e-5;
    // Haiku's share, splitting it, is far under a tenth of a cent.
    expect(usd.get(entryIds[0]!)! / (1.3 * reading)).toBeGreaterThan(1);
    expect(usd.get(entryIds[0]!)! - 1.3 * reading).toBeLessThan(0.001);
  });

  test("other scripts cost more than their length says, and pictures nothing", async () => {
    useClaude();
    const { entryIds } = await imported([{ body: "a".repeat(3500), on: "2020-01-01" }, { body: "ש".repeat(3500), on: "2020-01-01" }, { photo: true, on: "2020-01-01" }]);
    const { usd } = await estimateEntries(entryIds);
    expect(tokensOf("a".repeat(35))).toBeCloseTo(10);
    expect(tokensOf("ש".repeat(35))).toBe(35);
    expect(usd.get(entryIds[1]!)!).toBeGreaterThan(usd.get(entryIds[0]!)!);
    expect(usd.get(entryIds[2]!)).toBe(0);
  });

  test.each([
    ["claude", "claude:claude-opus-5-6", "SECOND_SELF_ANTHROPIC_API_KEY"],
    ["openai", "openai:gpt-5.5", "SECOND_SELF_OPENAI_API_KEY"],
  ])("a language model of %s is priced", async (_name, llm, key) => {
    Object.assign(process.env, { [key]: FAKE_KEY, AI_LLM: llm });
    const { id } = await imported([{ body: LONG, on: "2020-01-01" }]);
    expect(await estimateImport(id)).toMatchObject({ available: true });
    expect(await one(id)).toBeGreaterThan(0.01);
    expect(await one(id)).toBeLessThan(0.5);
  });

  test.each([
    ["openai", "openai:text-embedding-3-small", "SECOND_SELF_OPENAI_API_KEY", 0.00000002],
    ["gemini", "gemini:gemini-embedding-2", "SECOND_SELF_GEMINI_API_KEY", 0.0000002],
  ])("an embedding model of %s adds its price", async (_name, model, key, rate) => {
    useClaude();
    const { id } = await imported([{ body: "word ".repeat(7000), on: "2020-01-01" }]);
    const without = await one(id);
    Object.assign(process.env, { [key]: FAKE_KEY, AI_EMBEDDING: model });
    expect(await estimateImport(id)).toMatchObject({ available: true });
    expect((await one(id)) - without).toBeCloseTo(1.3 * 1.2 * 10_000 * rate, 5);
  });

  test.each([
    ["openai", "openai:whisper-1", "SECOND_SELF_OPENAI_API_KEY", 0.0001],
    ["assemblyai", "assemblyai", "SECOND_SELF_ASSEMBLYAI_API_KEY", 0.0000583333],
    ["deepgram, at its dearer price", "deepgram", "SECOND_SELF_DEEPGRAM_API_KEY", 0.0000866667],
  ])("a recording is transcribed by %s, and what is said in it read", async (_name, model, key, rate) => {
    useClaude();
    const { id } = await imported([{ audio: 600, on: "2020-01-01" }]);
    // With no speech model a recording stays as it is.
    const without = await one(id);
    Object.assign(process.env, { [key]: FAKE_KEY, AI_SPEECH_TO_TEXT: model });
    expect(await estimateImport(id)).toMatchObject({ available: true });
    expect((await one(id)) - without).toBeCloseTo(1.3 * 600 * rate, 4);
    expect(without).toBeGreaterThan(0.02); // 9,000 characters to read
  });

  test("a recording whose length is not known is judged by its size", async () => {
    useClaude();
    Object.assign(process.env, { SECOND_SELF_OPENAI_API_KEY: FAKE_KEY, AI_SPEECH_TO_TEXT: "openai:whisper-1" });
    const { id, entryIds } = await imported([{ on: "2020-01-01" }]);
    expect(await one(id)).toBe(0);
    const entry = await db().selectFrom("entries").selectAll().where("id", "=", entryIds[0]!).executeTakeFirstOrThrow();
    const asset = await addAsset(entry, { kind: "audio" });
    await attachFile(asset, mediaFiles.tone(), "audio/mp4");
    await db().updateTable("files").set({ byte_size: 8_000 * 600 }).execute();
    const bySize = await one(id);
    await db().updateTable("assets").set({ duration_ms: 600_000 }).where("id", "=", asset.id).execute();
    expect(bySize).toBeGreaterThan(0.06);
    expect(bySize).toBe(await one(id));
  });

  test("once a pass has run often enough, what it really cost is used", async () => {
    useClaude();
    Object.assign(process.env, { AI_LLM_RESOLVE: "none", AI_LLM_SUMMARY: "none" });
    const { id } = await imported([{ body: "x".repeat(200), on: "2020-01-01" }]);
    const before = await one(id);
    const rulebook = await currentRulebook("extract");
    const past = await db().insertInto("entries").values({ kind: "text", origin: "live", occurred_on: "2026-01-01" }).returningAll().executeTakeFirstOrThrow();
    const asset = await addAsset(past, { kind: "text", body: "y".repeat(100) });
    await db().insertInto("transcripts").values({ asset_id: asset.id, entry_id: past.id, text: "y".repeat(100), version: 1, source: "typed", current: true }).execute();
    const spend = (count: number, values: { model?: string; rule_version?: string; cost_usd?: number | null } = {}) =>
      db().insertInto("pipeline_runs").values(Array.from({ length: count }, () => ({ entry_id: past.id, rulebook_id: rulebook.id, pass: "extract", rule_version: `extract@${rulebook.version}`, status: "succeeded", model: "claude-sonnet-5-5", cost_usd: 0.5, input: "{}", ...values }))).execute();

    await spend(REAL_RUNS - 1);
    await spend(5, { model: "claude-opus-5-5" });
    await spend(5, { rule_version: "extract@1" });
    await spend(5, { cost_usd: null });
    expect(await one(id)).toBe(before);
    await spend(1);
    expect(await one(id)).toBeCloseTo((0.5 / 100) * 200, 6); // half a dollar for a hundred characters
  });
});

describe("when reading cannot be offered", () => {
  const offered = async (rows: Parameters<typeof imported>[0] = [{ body: "One.", on: "2020-01-01" }]) => {
    const { available, reason } = await estimateImport((await imported(rows)).id);
    return [available, reason];
  };

  test("no language model to split or to read", async () => {
    expect(await offered()).toEqual([false, "No language model is set up to split entries into moments."]);
    useClaude();
    process.env.AI_LLM_EXTRACT = "none";
    expect(await offered()).toEqual([false, "No language model is set up to find the people and plans in them."]);
    // One of the others may be missing.
    delete process.env.AI_LLM_EXTRACT;
    process.env.AI_LLM_RESOLVE = "none";
    expect(await offered()).toEqual([true, null]);
  });

  test("a model with no price, whichever pass would pay it", async () => {
    useClaude();
    for (const setting of ["AI_LLM_SEGMENT", "AI_LLM_EXTRACT", "AI_LLM_RESOLVE", "AI_LLM_SUMMARY"]) {
      process.env[setting] = "claude:claude-unheard-of";
      expect(await offered()).toEqual([false, "The price of claude-unheard-of isn't on file, so spending on it can't be limited."]);
      delete process.env[setting];
    }
    Object.assign(process.env, { SECOND_SELF_GEMINI_API_KEY: FAKE_KEY, AI_EMBEDDING: "gemini:gemini-embedding-001" });
    // On the price list, but it never says how much it was used.
    expect(await offered()).toEqual([false, "The price of gemini-embedding-001 isn't on file, so spending on it can't be limited."]);
  });

  test("a speech model with no price matters only when there is something to transcribe", async () => {
    useClaude();
    Object.assign(process.env, { SECOND_SELF_DEEPGRAM_API_KEY: FAKE_KEY, AI_SPEECH_TO_TEXT: "deepgram:nova-unheard-of" });
    expect(await offered()).toEqual([true, null]);
    expect(await offered([{ audio: 10, on: "2020-01-01" }])).toEqual([false, "The price of nova-unheard-of isn't on file, so spending on it can't be limited."]);
  });

  test("a model that is chosen but has no key", async () => {
    process.env.AI_LLM = "claude:claude-sonnet-5-5";
    expect(await offered()).toEqual([false, "claude-sonnet-5-5 is chosen but not set up, so old entries can't be read with it."]);
  });

  test("a model swapped out by a test is asked about like any other", () => {
    process.env.AI_LLM_SEGMENT = "openai:gpt-5.5";
    expect([ai.choice("llm", { use: "segment" }), ai.choice("llm"), ai.choice("embedding")]).toEqual([{ provider: "openai", model: "gpt-5.5" }, null, null]);
  });
});

test("five thousand entries are estimated quickly, by a few queries", async () => {
  useClaude();
  const { id } = await db().insertInto("imports").values({ filename: "journal.zip", status: "saved" }).returning("id").executeTakeFirstOrThrow();
  await sql`INSERT INTO entries (id, kind, origin, occurred_on, ai_mode, status) SELECT 100000 + n, 'text', 'imported', date '2010-01-01' + (n % 3650)::int, 'off', 'ready' FROM generate_series(1, 5000) n`.execute(db());
  await sql`INSERT INTO assets (id, entry_id, kind, body) SELECT 100000 + n, 100000 + n, 'text', repeat('A sentence about the day, by the sea. ', 40) FROM generate_series(1, 5000) n`.execute(db());
  await sql`INSERT INTO transcripts (id, asset_id, entry_id, text, version, source, current) SELECT id, id, entry_id, body, 1, 'typed', true FROM assets WHERE id > 100000`.execute(db());
  await sql`INSERT INTO import_items (import_id, position, uid, status, entry_id) SELECT ${id}, n, 'dayone:' || n, 'saved', 100000 + n FROM generate_series(1, 5000) n`.execute(db());
  const started = performance.now();
  const estimate = await estimateImport(id);
  const ms = performance.now() - started;
  console.log(`estimate for 5,000 entries: ${Math.round(ms)} ms`);
  expect(estimate.years.reduce((sum, year) => sum + year.entries, 0)).toBe(5000);
  expect(ms).toBeLessThan(5000);
});
