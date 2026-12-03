import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { NotConfigured, ai } from "../src/ai";
import { resetConfig } from "../src/config";
import { addDays, dayIn } from "../src/domain/when";
import { db } from "../src/db";
import { RoutedLlm, deciding, extracting, item, matching, mention } from "./support/fake-extraction";
import { client, createOwner, process as processEntry, runsOf, textEntry } from "./support/helpers";

// One language model serves every pass unless a pass is given its own:
// AI_LLM_SEGMENT, AI_LLM_EXTRACT, AI_LLM_RESOLVE, AI_LLM_SUMMARY, AI_LLM_PROPOSE.

const TODAY = dayIn("UTC");
const MODEL_KEYS = [
  "AI_LLM", "AI_LLM_SEGMENT", "AI_LLM_EXTRACT", "AI_LLM_RESOLVE", "AI_LLM_SUMMARY", "AI_LLM_PROPOSE",
  "SECOND_SELF_OPENAI_API_KEY", "SECOND_SELF_ANTHROPIC_API_KEY", "SECOND_SELF_GEMINI_API_KEY",
  "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY",
  "SECOND_SELF_ANTHROPIC_WORKSPACE_ID", "ANTHROPIC_WORKSPACE_ID",
];
const KEYS = [...MODEL_KEYS, "NODE_ENV"];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

// Whatever the shell holds (the owner's own key included), each test starts from none of it.
beforeEach(() => {
  for (const key of MODEL_KEYS) delete process.env[key];
  resetConfig();
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  resetConfig();
});

describe("configuration", () => {
  test("a pass with no setting of its own uses AI_LLM; one with a setting uses that, or none", () => {
    process.env.SECOND_SELF_OPENAI_API_KEY = "test-key";
    process.env.SECOND_SELF_ANTHROPIC_API_KEY = "test-key";
    process.env.AI_LLM = "claude:claude-opus-5-5";
    process.env.AI_LLM_EXTRACT = "openai:gpt-5.4-mini";
    process.env.AI_LLM_SUMMARY = "none";

    const extract = ai.for("llm", { use: "extract" });
    expect([extract.provider, extract.model]).toEqual(["openai", "gpt-5.4-mini"]);
    for (const use of ["segment", "resolve", "propose"] as const) {
      const llm = ai.for("llm", { use });
      expect([use, llm.provider, llm.model]).toEqual([use, "claude", "claude-opus-5-5"]);
    }
    // Asking without a pass is asking about the main model, as before.
    expect(ai.for("llm").model).toBe("claude-opus-5-5");
    expect(ai.available("llm")).toBe(true);

    expect(ai.available("llm", { use: "summary" })).toBe(false);
    expect(() => ai.for("llm", { use: "summary" })).toThrow(NotConfigured);
    expect(() => ai.for("llm", { use: "summary" })).toThrow("No language model is configured for summary sheets: AI_LLM_SUMMARY is none.");

    // `models` is unchanged; the passes that differ are listed beside it.
    expect(ai.configuration().llm).toEqual({ provider: "claude", model: "claude-opus-5-5" });
    expect(ai.llmByPass()).toEqual({ extract: { provider: "openai", model: "gpt-5.4-mini" }, summary: null });
  });

  test("unset, every pass follows AI_LLM's own defaults from the keys present; a pass may have a model when the main one is off", () => {
    process.env.NODE_ENV = "development";
    process.env.SECOND_SELF_ANTHROPIC_API_KEY = "test-key";
    delete process.env.AI_LLM;
    resetConfig();
    for (const use of ["segment", "extract", "resolve", "summary", "propose"] as const) {
      expect(ai.for("llm", { use }).model).toBe("claude-opus-5-5");
    }
    expect(ai.llmByPass()).toEqual({});

    process.env.AI_LLM = "none";
    process.env.AI_LLM_SEGMENT = "claude:claude-haiku-5-5";
    expect(ai.available("llm")).toBe(false);
    expect(ai.available("llm", { use: "segment" })).toBe(true);
    expect(ai.available("llm", { use: "extract" })).toBe(false);
    expect(ai.llmByPass()).toEqual({ segment: { provider: "claude", model: "claude-haiku-5-5" } });

    // A setting the same as the main one is not listed as different.
    process.env.AI_LLM = "claude:claude-haiku-5-5";
    expect(ai.llmByPass()).toEqual({});
  });

  test("a test's fake for the main model serves every pass, and one pass can be given its own", async () => {
    const main = new RoutedLlm();
    const small = new RoutedLlm({}, "fake-small");
    await ai.with({ llm: main, llm_by_pass: { extract: small } }, async () => {
      expect(ai.for("llm", { use: "extract" }).model).toBe("fake-small");
      expect(ai.for("llm", { use: "propose" }).model).toBe("fake-llm");
      expect(ai.for("llm").model).toBe("fake-llm"); // adapters come back metered, so compared by name
      expect(ai.llmByPass()).toEqual({ extract: { provider: "fake", model: "fake-small" } });
      // A later override for the whole model keeps the pass's own.
      await ai.with({ llm: new RoutedLlm({}, "fake-other") }, async () => {
        expect(ai.for("llm", { use: "extract" }).model).toBe("fake-small");
      });
    });
    // A fake for the main model alone wins over any per-pass setting in the environment.
    process.env.AI_LLM_EXTRACT = "openai:gpt-5.4-mini";
    await ai.with({ llm: main }, async () => {
      expect(ai.for("llm", { use: "extract" }).model).toBe("fake-llm");
      expect(ai.llmByPass()).toEqual({});
    });
    expect(ai.available("llm", { use: "extract" })).toBe(true);
    ai.reset();
  });
});

describe("the pipeline asks each pass's own model", () => {
  test("extract and the summary sheets answer from their own models, and the runs record which", async () => {
    const main = new RoutedLlm();
    const reader = new RoutedLlm({}, "fake-reader");
    const writer = new RoutedLlm({}, "fake-writer");
    reader.handlers.extraction = extracting({
      sailing: {
        mentions: [mention("my sister", "person", { name: "Dana", relation: "sister", quote: "Went sailing with my sister Dana." })],
        items: [item("event", "Went sailing", "Went sailing with my sister Dana.")],
      },
    });

    const entry = await ai.with({ llm: main, llm_by_pass: { extract: reader, summary: writer } }, async () => processEntry(await textEntry("Went sailing with my sister Dana.", TODAY)));

    expect(reader.count("extraction")).toBe(1);
    expect(writer.count("summaries")).toBe(1);
    expect(main.calls).toEqual([]);
    expect((await runsOf(entry, "extract")).map((run) => [run.status, run.provider, run.model])).toEqual([["succeeded", "fake", "fake-reader"]]);
    const sheets = (await runsOf(entry, "connect")).filter((run) => (run.input as { step: string }).step === "summaries");
    expect(sheets.map((run) => [run.status, run.model])).toEqual([["succeeded", "fake-writer"]]);
  });

  test("resolve and propose answer from their own models, and the runs record which", async () => {
    const main = new RoutedLlm();
    main.handlers.extraction = extracting({
      Coffee: { mentions: [mention("Dana Levi", "person", { name: "Dana Levi" })] },
      "was late": { mentions: [mention("Dana", "person", { name: "Dana", quote: "Dana was late again." })] },
      "Sent the landlord": { items: [item("accomplishment", "Sent the landlord the email", "Sent the landlord that email", { tense: "past" })] },
    });
    const matcher = new RoutedLlm({}, "fake-matcher");
    const judge = new RoutedLlm({ resolution: deciding({ decision: "same" }) }, "fake-judge");
    const closer = new RoutedLlm({ done_match: matching({ "": [{ target: (input) => input.match(/^(task:\d+)/m)![1]! }] }) }, "fake-closer");
    const fakes = { llm: main, llm_by_pass: { resolve: judge, propose: closer, summary: matcher } };

    await ai.with(fakes, async () => processEntry(await textEntry("Coffee with Dana Levi.", addDays(TODAY, -1))));
    const second = await ai.with(fakes, async () => processEntry(await textEntry("Dana was late again.", TODAY)));
    expect(judge.count("resolution")).toBe(1);
    expect((await runsOf(second, "resolve")).map((run) => [run.status, run.model])).toEqual([["succeeded", "fake-judge"]]);

    await db().insertInto("tasks").values({ title: "Email the landlord", due_on: TODAY }).execute();
    const evening = await ai.with(fakes, async () => processEntry(await textEntry("Sent the landlord that email.", TODAY)));
    expect(closer.count("done_match")).toBe(1);
    expect((await runsOf(evening, "propose")).map((run) => [run.status, run.model])).toEqual([["succeeded", "fake-closer"]]);
    expect((await db().selectFrom("tasks").select("status").executeTakeFirstOrThrow()).status).toBe("done");
    expect([main.count("resolution"), main.count("done_match"), main.count("summaries")]).toEqual([0, 0, 0]);
  });

  test("none for one pass is no model for that pass only: segment falls back to the rules, extract is skipped", async () => {
    const long = [
      "This morning I walked along the river for an hour and thought about the move.",
      "The light was low and cold, and the path was almost empty.",
      "Later I sat down with the budget and went through every line of it again.",
      "In the evening I called my sister and we talked about her new job for a long while.",
    ].join(" ");
    const main = new RoutedLlm({ segment: () => ({ moments: [{ first_sentence: 1, last_sentence: 4, label: "the day" }] }) });

    const entry = await ai.with({ llm: main, llm_by_pass: { segment: null } }, async () => processEntry(await textEntry(long, TODAY)));
    expect(main.count("segment")).toBe(0);
    const [segment] = await runsOf(entry, "segment");
    expect([(segment!.output as { method: string }).method, segment!.model]).toEqual(["rules", null]);
    expect((await runsOf(entry, "extract")).map((run) => run.status)).toEqual(["succeeded"]);

    const other = await ai.with({ llm: main, llm_by_pass: { extract: null } }, async () => processEntry(await textEntry(long, addDays(TODAY, -1))));
    const [split] = await runsOf(other, "segment");
    expect([(split!.output as { method: string }).method, split!.model]).toEqual(["model", "fake-llm"]);
    expect((await runsOf(other, "extract")).map((run) => [run.status, run.output])).toEqual([["skipped", { reason: "No language model is configured" }]]);
    expect(main.count("extraction")).toBe(1); // only the first entry's
  });
});

describe("GET /api/status", () => {
  test("lists only the passes whose model differs from the main one", async () => {
    const api = await client();
    await api.signIn(await createOwner());

    process.env.AI_LLM = "claude:claude-opus-5-5";
    const plain = (await api.get("/api/status")).json;
    expect(plain.models.llm).toEqual({ provider: "claude", model: "claude-opus-5-5" });
    expect(plain.llm_by_pass).toBeUndefined();

    process.env.AI_LLM_EXTRACT = "openai:gpt-5.4-mini";
    process.env.AI_LLM_PROPOSE = "claude:claude-opus-5-5"; // the same as the main one
    process.env.AI_LLM_RESOLVE = "none";
    const status = (await api.get("/api/status")).json;
    expect(status.models.llm).toEqual({ provider: "claude", model: "claude-opus-5-5" });
    expect(status.llm_by_pass).toEqual({ extract: { provider: "openai", model: "gpt-5.4-mini" }, resolve: null });
  });
});
