import { recordRun } from "../src/pipeline/pass";
import { sql } from "kysely";
import { describe, expect, test } from "vitest";
import { AiError, ai } from "../src/ai";
import { db, json } from "../src/db";
import { currentRulebook } from "../src/domain/rulebooks";
import { FakeEmbedding, FakeSpeech } from "./support/fake-ai";
import { RoutedLlm, item, mention } from "./support/fake-extraction";
import { recordRun } from "../src/pipeline/pass";
import { createEntity } from "../src/domain/extraction";
import { activeMoments, client, createOwner, firstAsset, mediaEntry, process as run, reload, runsOf, textEntry, today } from "./support/helpers";
import { mediaFiles } from "./support/media-files";

// A monthly ceiling on what the passes spend on models. Once this month's
// recorded spend reaches it, no pass calls a paid model: the entry is kept,
// what was captured stays, and the entry says it is paused until a retry.

const LONG =
  "Went sailing with Dana this morning. The wind was strong and I loved it. I really want to learn to sail " +
  "properly.\n\nAfter lunch I worked on the journal app. I should email the landlord about the heating " +
  "tomorrow. It keeps cutting out at night and I am tired of it. Mornings are clearly my best working hours.";

const PAUSED = "Paused: this month's model budget of $1 is used up. Raise AI_MONTHLY_LIMIT_USD or wait until next month.";

/** Spending already recorded this month (or at another time), as a pipeline run would record it. */
async function spent(usd: number, at = new Date()): Promise<void> {
  const entry = await textEntry("An earlier entry.");
  const rulebook = await db().selectFrom("rulebooks").select("id").where("pass", "=", "extract").executeTakeFirstOrThrow();
  await db()
    .insertInto("pipeline_runs")
    .values({ entry_id: entry.id, rulebook_id: rulebook.id, pass: "extract", rule_version: "extract@1", trigger: "upload", status: "succeeded", input: "{}", cost_usd: usd, created_at: at, started_at: at })
    .execute();
}

const extracting = () =>
  new RoutedLlm({
    segment: () => ({ moments: [{ first_sentence: 1, last_sentence: 7, label: "the day" }] }),
    // The intention, in whichever moment holds it.
    extraction: (input) => {
      const blocks = input.split(/^\[(\d+)\]\n/m).slice(1);
      const index = blocks.findIndex((block, i) => i % 2 === 1 && block.includes("landlord"));
      const moment = index > 0 ? Number(blocks[index - 1]) : null;
      return { extractions: moment ? [{ moment, mentions: [], items: [item("intention", "email the landlord", "email the landlord")] }] : [] };
    },
  });

describe("what a run records it spent", () => {
  test("a paid answer that was unusable counts though the rules split the entry", async () => {
    const llm = new RoutedLlm({ segment: () => ({ moments: [{ first_sentence: 1, last_sentence: 2, label: "part" }] }) });
    const entry = await ai.with({ llm }, async () => run(await textEntry(LONG)));
    const [segment] = await runsOf(entry, "segment");
    expect(segment!.output).toMatchObject({ method: "rules" });
    expect(Number(segment!.cost_usd)).toBeCloseTo(0.003, 6);
  });

  test("every call counts once, reported by the pass or not; one of unknown price is said so and hides nothing", async () => {
    const entry = await textEntry("A quiet day at home.");
    const costs: (number | null)[] = [0.01, 0.02, null];
    const llm = { provider: "fake", model: "fake", json: async () => ({ data: {}, provider: "fake", model: "fake", usage: {}, cost_usd: costs.shift()! }) };
    const calls = (times: number, reported: number | null) =>
      ai.with({ llm }, () =>
        recordRun({ trigger: "upload", versions: {} }, { pass: "extract", entryId: entry.id, input: {} }, async () => {
          for (let call = 0; call < times; call += 1) await ai.for("llm").json({ instructions: "", input: "", schema: {} });
          return { output: {}, cost_usd: reported, usage: { input_tokens: 1 } };
        }),
      );
    const both = await calls(2, 0.01);
    expect([Number(both.cost_usd), both.usage]).toEqual([0.03, { input_tokens: 1 }]);
    costs.unshift(0.04);
    const mixed = await calls(2, null);
    expect([Number(mixed.cost_usd), mixed.usage]).toEqual([0.04, { input_tokens: 1, unpriced_calls: 1 }]);
    costs.push(null);
    expect((await calls(1, null)).cost_usd).toBeNull();
  });
});

describe("the monthly model budget", () => {
  test("a recording is not sent to the speech service once the month's budget is used up, and is read on a retry once it is raised", async () => {
    process.env.AI_MONTHLY_LIMIT_USD = "1";
    await spent(1.5);
    const speech = new FakeSpeech([{ text: "I called my sister today.", start_ms: 0, end_ms: 1800, confidence: 0.9 }]);
    const entry = await mediaEntry("audio", mediaFiles.tone(), "audio/mp4", "voice");

    const paused = await ai.with({ speech_to_text: speech }, () => run(entry));
    expect(speech.calls).toBe(0);
    expect([paused.status, paused.status_detail]).toEqual(["failed", PAUSED]);
    const asset = await firstAsset(entry);
    expect([asset.status, asset.status_detail]).toEqual(["failed", PAUSED]);
    expect(await db().selectFrom("files").select("id").where("asset_id", "=", asset.id).where("role", "=", "original").execute()).toHaveLength(1); // nothing lost

    process.env.AI_MONTHLY_LIMIT_USD = "5";
    const retried = await ai.with({ speech_to_text: speech }, () => run(entry, { trigger: "upload" }));
    expect(speech.calls).toBe(1);
    expect([retried.status, retried.status_detail]).toEqual(["ready", null]);
  });

  test("typed text is still captured: moments by the rules, and no paid reading until a retry", async () => {
    process.env.AI_MONTHLY_LIMIT_USD = "1";
    await spent(1);
    const llm = extracting();
    const embedding = new FakeEmbedding();

    const entry = await ai.with({ llm, embedding }, async () => run(await textEntry(LONG, today())));
    expect(llm.calls).toHaveLength(0);
    expect(embedding.purposes).toHaveLength(0);
    expect([entry.status, entry.status_detail]).toEqual(["failed", PAUSED]);
    expect(await activeMoments(entry)).toHaveLength(2); // split by the rules
    const [segment] = await runsOf(entry, "segment");
    expect(segment!.output).toMatchObject({ method: "rules", fallback_reason: PAUSED });

    process.env.AI_MONTHLY_LIMIT_USD = "none";
    const retried = await ai.with({ llm, embedding }, () => run(entry));
    expect(llm.count("extraction")).toBe(1);
    expect(embedding.purposes.length).toBeGreaterThan(0);
    expect(retried.status).toBe("ready");
    expect(await db().selectFrom("suggestions").select("id").where("entry_id", "=", entry.id).execute()).toHaveLength(1);
  });

  test("a run's cost counts every paid call it made, also an embedding beside the model's answer", async () => {
    const entry = await textEntry(LONG);
    const embedding = Object.assign(new FakeEmbedding(), { embed: async () => ({ vectors: [], provider: "fake", model: "fake", usage: {}, cost_usd: 0.004 }) });
    const recorded = await ai.with({ llm: extracting(), embedding }, () =>
      recordRun({ trigger: "upload", versions: {} }, { pass: "resolve", entryId: entry.id, input: {} }, async () => {
        await ai.for("embedding").embed(["Dana"]);
        const answer = await ai.for("llm").json({ instructions: "", input: "", schema: {}, name: "extraction" });
        return { output: {}, cost_usd: answer.cost_usd }; // the pass reports only the model's 0.003
      }),
    );
    expect(Number(recorded.cost_usd)).toBe(0.007);
  });

  test("only this month's spending counts, in the owner's time zone", async () => {
    const owner = await createOwner();
    await db().updateTable("users").set({ time_zone: "Pacific/Auckland" }).where("id", "=", owner.user.id).execute();
    process.env.AI_MONTHLY_LIMIT_USD = "1";
    // Spent long ago, and just before this month began where the owner lives.
    await spent(50, new Date("2025-01-15T00:00:00Z"));
    const { rows } = await sql<{ start: Date }>`SELECT (date_trunc('month', now() AT TIME ZONE 'Pacific/Auckland') AT TIME ZONE 'Pacific/Auckland') AS start`.execute(db());
    await spent(50, new Date(rows[0]!.start.getTime() - 60_000));
    await spent(0.25, new Date(rows[0]!.start.getTime() + 60_000));

    const llm = extracting();
    const entry = await ai.with({ llm }, async () => run(await textEntry(LONG)));
    expect(llm.count("extraction")).toBe(1);
    expect(entry.status).toBe("ready");

    const api = await client();
    await api.signIn(owner);
    const status = (await api.get("/api/status")).json;
    expect(status.monthly_limit_usd).toBe(1);
    expect(status.spend_month_usd).toBeCloseTo(0.25 + 0.003 * 2, 6);
  });

  test("the default ceiling is $25, and none or 0 switch it off", async () => {
    const owner = await createOwner();
    const api = await client();
    await api.signIn(owner);
    expect((await api.get("/api/status")).json.monthly_limit_usd).toBe(25);

    await spent(30);
    process.env.AI_MONTHLY_LIMIT_USD = "0";
    expect((await api.get("/api/status")).json.monthly_limit_usd).toBeNull();
    const llm = extracting();
    const entry = await ai.with({ llm }, async () => run(await textEntry(LONG)));
    expect(llm.count("extraction")).toBe(1);
    expect((await reload(entry)).status).toBe("ready");
  });

  describe("within one pass", () => {
    /** Reads each moment in a request of its own; the second request breaks. */
    async function oneMomentPerRequest() {
      const rulebook = await currentRulebook("extract");
      await db().updateTable("rulebooks").set({ params: json({ ...rulebook.params, window_moments: 1 }) }).where("id", "=", rulebook.id).execute();
    }

    test("a pass that paid for some requests and then failed still records what it spent", async () => {
      await oneMomentPerRequest();
      let calls = 0;
      const llm = new RoutedLlm({
        extraction: () => {
          calls += 1;
          if (calls === 2) throw new AiError("The model's answer could not be read");
          return { extractions: [] };
        },
      });
      const entry = await ai.with({ llm }, async () => run(await textEntry(LONG)));
      expect(calls).toBe(2);
      const [extract] = await runsOf(entry, "extract");
      expect(extract!.status).toBe("failed");
      expect(Number(extract!.cost_usd)).toBeCloseTo(0.003, 6);
    });

    test("the budget is checked between the requests of one pass, counting what the pass has spent so far", async () => {
      await oneMomentPerRequest();
      process.env.AI_MONTHLY_LIMIT_USD = "1";
      await spent(0.998);
      const llm = new RoutedLlm();
      const entry = await ai.with({ llm }, async () => run(await textEntry(LONG)));
      expect(llm.count("extraction")).toBe(1); // 0.998 + 0.003 reached the ceiling before the second
      expect([entry.status, entry.status_detail]).toEqual(["failed", PAUSED]);
      expect(Number((await runsOf(entry, "extract"))[0]!.cost_usd)).toBeCloseTo(0.003, 6);
    });
  });

  describe("what needs no model goes on", () => {
    test("resolve still matches names it knows when the budget stops the embeddings", async () => {
      const dana = await createEntity({ kind: "person", name: "Dana" });
      process.env.AI_MONTHLY_LIMIT_USD = "1";
      await spent(0.998); // extraction's one request reaches the ceiling
      const llm = new RoutedLlm({
        extraction: () => ({ extractions: [{ moment: 1, mentions: [mention("Dana", "person"), mention("Lisbon", "place")], items: [] }] }),
      });
      const embedding = new FakeEmbedding();
      const entry = await ai.with({ llm, embedding }, async () => run(await textEntry("Dana is moving to Lisbon.")));

      expect(embedding.purposes).toHaveLength(0);
      const mentions = await db().selectFrom("mentions").innerJoin("entities", "entities.id", "mentions.entity_id").select(["mentions.surface", "entities.id", "entities.name"]).where("mentions.entry_id", "=", entry.id).where("mentions.active", "=", true).orderBy("mentions.id").execute();
      expect(mentions.map((row) => [row.surface, row.name])).toEqual([
        ["Dana", "Dana"],
        ["Lisbon", "Lisbon"],
      ]);
      expect(mentions[0]!.id).toBe(dana.id);
      expect((await runsOf(entry, "resolve"))[0]!.status).toBe("succeeded");
    });

    test("moments split by the rules for the budget are split again by the model on a retry once it allows", async () => {
      process.env.AI_MONTHLY_LIMIT_USD = "1";
      await spent(1);
      const llm = extracting();
      const entry = await ai.with({ llm }, async () => run(await textEntry(LONG)));
      expect(await activeMoments(entry)).toHaveLength(2); // by the rules
      expect([entry.status, entry.status_detail]).toEqual(["failed", PAUSED]);

      process.env.AI_MONTHLY_LIMIT_USD = "5";
      const retried = await ai.with({ llm }, () => run(entry));
      expect(llm.count("segment")).toBe(1);
      const moments = await activeMoments(entry);
      expect(moments.map((moment) => moment.label)).toEqual(["the day"]); // the model's split
      expect(retried.status).toBe("ready");
      expect(llm.count("extraction")).toBe(1);
    });
  });
});
