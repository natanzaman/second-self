import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "kysely";
import { describe, expect, test } from "vitest";
import { EXTRACTION_SCHEMA_WITH_BEFORE } from "../src/ai/extraction-schemas";
import { apiRoot } from "../src/config";
import { AiError, TransientError, ai } from "../src/ai";
import { db, json } from "../src/db";
import type { EntityRow, EntryRow } from "../src/db/schema";
import { findEntry, setArchived } from "../src/domain/entries";
import { mergeEntities } from "../src/domain/entities";
import { createEntity, nameSimilarity, phraseSimilarity } from "../src/domain/extraction";
import { correctTranscript } from "../src/domain/transcripts";
import { answerSuggestion, dismissSuggestion } from "../src/domain/suggestions";
import { addDays, dayIn, instantIn } from "../src/domain/when";
import { QUEUES, enqueueProcessing } from "../src/pipeline";
import { summarise } from "../src/pipeline/connect";
import { locate } from "../src/pipeline/extract";
import { RETRY_LIMIT } from "../src/pipeline/queue";
import { FakeEmbedding, Unavailable } from "./support/fake-ai";
import { RoutedLlm, deciding, extracting, intention, item, matching, mention, when, type Found } from "./support/fake-extraction";
import { activeMoments, client, createOwner, currentTranscriptOf, firstAsset, performJobs, process, reload, runsOf, textEntry } from "./support/helpers";
import { queue } from "./support/setup";

// Entries are dated around the real today, because suggestions are only made
// for recent entries and reminders only for times still to come.
const TODAY = dayIn("UTC");
const TOMORROW = addDays(TODAY, 1);
const YESTERDAY = addDays(TODAY, -1);

const entities = (kind?: string) => {
  let scope = db().selectFrom("entities").selectAll();
  if (kind) scope = scope.where("kind", "=", kind);
  return scope.orderBy("id").execute();
};
const entity = async (name: string): Promise<EntityRow> => db().selectFrom("entities").selectAll().where("name", "=", name).executeTakeFirstOrThrow();
const mentionsOf = (entityId: number) => db().selectFrom("mentions").selectAll().where("entity_id", "=", entityId).where("active", "=", true).orderBy("id").execute();
const itemsOf = (entry: Pick<EntryRow, "id">, active = true) => db().selectFrom("extracted_items").selectAll().where("entry_id", "=", entry.id).where("active", "=", active).orderBy("id").execute();
const suggestions = (status?: string) => {
  let scope = db().selectFrom("suggestions").selectAll();
  if (status) scope = scope.where("status", "=", status);
  return scope.orderBy("id").execute();
};
const passes = async (entry: Pick<EntryRow, "id">) => (await runsOf(entry)).map((run) => [run.pass, (run.input as { step?: string }).step ?? null, run.status].filter(Boolean).join(":"));

/** Processes a typed entry with a model that finds the given things in it. */
async function read(body: string, found: Record<string, Found>, options: { on?: string; llm?: RoutedLlm } = {}): Promise<{ entry: EntryRow; llm: RoutedLlm }> {
  const llm = options.llm ?? new RoutedLlm();
  llm.handlers.extraction = extracting(found);
  const entry = await ai.with({ llm }, async () => process(await textEntry(body, options.on ?? TODAY)));
  return { entry, llm };
}

describe("extract: what each moment holds", () => {
  const TEXT = "Went sailing with my sister Dana this morning.  I should email the landlord about the heating tomorrow.";

  test("mentions and items are kept with their exact quotes, and anything not in the text is dropped", async () => {
    const { entry } = await read(TEXT, {
      "sailing with my sister": {
        mentions: [
          mention("my sister", "person", { name: "Dana", relation: "sister", quote: "Went sailing with my sister Dana this morning." }),
          mention("the landlord", "person", { relation: "landlord", quote: "I should email the landlord about the heating tomorrow." }),
          mention("sailing", "interest", { name: "sailing", quote: "went sailing with my sister" }),
          mention("Tom", "person", { name: "Tom", quote: "Tom came along too." }), // not in the entry
          mention("she", "person", { quote: "she" }), // a pronoun
          mention("the old port", "place", { quote: "a quote that is not there" }), // the words are not in the entry either
        ],
        items: [
          item("event", "Went sailing with Dana", "went sailing with my sister dana this morning", { tense: "past", when: when({ words: "this morning", day: "today", part_of_day: "morning" }) }),
          intention("Email the landlord about the heating", "“I should email the landlord   about the heating tomorrow.”", "need", { when: when({ words: "tomorrow", day: "tomorrow" }) }),
          item("accomplishment", "Paid the rent", "I finally paid the rent."), // made up
          item("self_description", "", "I should email"), // nothing said
        ],
      },
    });

    expect(entry.status).toBe("ready");
    const [moment] = await activeMoments(entry);
    const items = await itemsOf(entry);
    expect(items.map((row) => [row.kind, row.text])).toEqual([
      ["event", "Went sailing with Dana"],
      ["intention", "Email the landlord about the heating"],
    ]);
    // Every quote is the moment's own text, whatever case, quote marks or spacing the model returned.
    expect(items[0]!.quote).toBe("Went sailing with my sister Dana this morning");
    expect(items[1]!.quote).toBe("I should email the landlord about the heating tomorrow.");
    for (const row of items) expect(moment!.text).toContain(row.quote);

    const details = items[1]!.details as { action: string; commitment: string; resolved: { date: string }; when: { day: string } };
    expect([details.action, details.commitment, details.when.day]).toEqual(["Email the landlord about the heating", "need", "tomorrow"]);
    expect(details.resolved.date).toBe(TOMORROW); // counted from the entry's own day, in code
    expect((items[0]!.details as { resolved: { date: string; part_of_day: string } }).resolved).toMatchObject({ date: TODAY, part_of_day: "morning" });

    const [run] = await runsOf(entry, "extract");
    const output = run!.output as { moment_ids: number[]; mentions: { surface: string }[]; dropped: { text: string; reason: string }[] };
    expect([run!.status, run!.rule_version, run!.model, Number(run!.cost_usd)]).toEqual(["succeeded", "extract@3", "fake-llm", 0.003]);
    expect(output.moment_ids).toEqual([moment!.id]);
    expect((run!.input as { moments: { text: string }[] }).moments[0]!.text).toBe(moment!.text); // the full input is saved
    expect(output.mentions.map((found) => found.surface)).toEqual(["my sister", "the landlord", "sailing"]);
    expect(output.dropped.map((dropped) => [dropped.text, dropped.reason])).toEqual([
      ["Tom", "the words are not in the moment"],
      ["she", "a pronoun, not a mention"],
      ["the old port", "the words are not in the moment"],
      ["Paid the rent", "the quote is not in the moment"],
      ["I should email", "no text or unknown kind"],
    ]);
  });

  test("the model is told the entry's day and sees each moment by number", async () => {
    const { llm } = await read(TEXT, {}, { on: "2026-11-27" });
    const [call] = llm.calls.filter((made) => made.name === "extraction");
    expect(call).toMatchObject({ reuse: undefined }); // one request: nothing to reuse the instructions for
    expect(call!.input).toBe(`Entry date: Friday 2026-11-27\n\nMoments:\n\n[1]\n${TEXT}`);
  });

  test("finding a quote forgives spacing, case and look-alike punctuation, and nothing else", () => {
    const text = "I don’t know.\nMaybe I’ll call   Dana — tomorrow.";
    expect(locate(text, "i don't know.")).toEqual({ start: 0, end: 13 });
    const found = locate(text, "Maybe I'll call Dana - tomorrow")!;
    expect(text.slice(found.start, found.end)).toBe("Maybe I’ll call   Dana — tomorrow");
    expect(locate(text, '"call Dana"...')).not.toBeNull();
    expect(locate(text, "call Dan tomorrow")).toBeNull();
    expect(locate(text, "")).toBeNull();
    // Whole words only: "Tom" is not in "tomorrow", and "Dan" is not in "Dana".
    expect(locate(text, "Tom")).toBeNull();
    expect(locate(text, "Dan")).toBeNull();
    expect(locate(text, "dana")).toEqual({ start: 32, end: 36 });
  });

  test("a long entry is read a window of moments at a time", async () => {
    const paragraphs = Array.from({ length: 5 }, (_, index) => `Paragraph ${index + 1} is about topic number ${index + 1} and nothing else at all, said plainly and at some length here.`);
    const llm = new RoutedLlm();
    const rulebook = await db().selectFrom("rulebooks").selectAll().where("pass", "=", "extract").where("active", "=", true).executeTakeFirstOrThrow();
    await db().updateTable("rulebooks").set({ params: json({ ...rulebook.params, window_moments: 2 }) }).where("id", "=", rulebook.id).execute();

    const { entry } = await read(paragraphs.join("\n\n"), { "topic number 4": { items: [item("event", "Topic four came up", "topic number 4", { tense: "past" })] } }, { llm });

    expect(await activeMoments(entry)).toHaveLength(5);
    expect(llm.count("extraction")).toBe(3); // 2 + 2 + 1
    const asked = llm.calls.filter((call) => call.name === "extraction");
    expect(asked.map((call) => call.reuse)).toEqual([true, true, true]); // the same instructions, three times
    expect(new Set(asked.map((call) => call.instructions)).size).toBe(1);
    const [found] = await itemsOf(entry);
    expect(found!.quote).toBe("topic number 4");
    expect((await activeMoments(entry))[3]!.id).toBe(found!.moment_id); // numbered within its window, attached to the right moment
  });
});

describe("resolve: who or what each mention is", () => {
  test("'my sister' and her name become one person once an entry gives both", async () => {
    await read("I should call my sister.", { "my sister": { mentions: [mention("my sister", "person", { relation: "sister" })] } }, { on: YESTERDAY });
    const [standIn] = await entities("person");
    expect([standIn!.name, standIn!.relation]).toEqual(["My sister", "sister"]);

    await read("Lunch with my sister Dana.", { Lunch: { mentions: [mention("my sister", "person", { name: "Dana", relation: "sister", quote: "Lunch with my sister Dana." })] } });
    await read("Dana called about the move.", { "Dana called": { mentions: [mention("Dana", "person", { name: "Dana" })] } });
    await read("My sister was right.", { "was right": { mentions: [mention("My sister", "person", { relation: "sister" })] } });

    const people = await entities("person");
    expect(people).toHaveLength(1);
    expect([people[0]!.name, people[0]!.relation]).toEqual(["Dana", "sister"]);
    expect(people[0]!.aliases).toEqual(["My sister"]); // the old stand-in name stays findable
    expect((await mentionsOf(people[0]!.id)).map((row) => row.surface)).toEqual(["my sister", "my sister", "Dana", "My sister"]);
  });

  test("a named person and an earlier stand-in for the same relation are merged, and the stand-in stays on record", async () => {
    await read("Dana came by.", { "came by": { mentions: [mention("Dana", "person", { name: "Dana" })] } }, { on: YESTERDAY });
    await read("My sister is moving.", { moving: { mentions: [mention("My sister", "person", { relation: "sister" })] } }, { on: YESTERDAY });
    expect((await entities("person")).map((person) => person.name)).toEqual(["Dana", "My sister"]);

    await read("My sister Dana found a flat.", { "found a flat": { mentions: [mention("My sister", "person", { name: "Dana", relation: "sister", quote: "My sister Dana found a flat." })] } });

    const dana = await entity("Dana");
    const standIn = await entity("My sister");
    expect(standIn.merged_into_id).toBe(dana.id);
    expect([dana.relation, dana.aliases, dana.mention_count, dana.entry_count]).toEqual(["sister", ["My sister"], 3, 3]);
    expect([standIn.mention_count, await mentionsOf(standIn.id)]).toEqual([0, []]);

    // A later "my sister" goes to Dana, never to the merged stand-in.
    await read("Called my sister.", { Called: { mentions: [mention("my sister", "person", { relation: "sister" })] } });
    expect((await entity("Dana")).mention_count).toBe(4);
  });

  test("a name that only resembles a known one is put to the model: same, new, or unclear", async () => {
    await read("Coffee with Dana Levi.", { Coffee: { mentions: [mention("Dana Levi", "person", { name: "Dana Levi" })] } }, { on: YESTERDAY });
    const known = await entity("Dana Levi");

    // Same: attached, and the short name becomes an alias so no question is needed next time.
    const same = new RoutedLlm({ resolution: deciding({ decision: "same" }) });
    await read("Dana was late again.", { "was late": { mentions: [mention("Dana", "person", { name: "Dana", quote: "Dana was late again." })] } }, { llm: same });
    expect(same.calls.find((call) => call.name === "resolution")!.input).toBe(
      // The model is shown who is known already, with their sheet.
      `Mention 1: "Dana" (person)\n  Said in: "Dana was late again."\n  Known already:\n  - id ${known.id}: Dana Levi (person). You have mentioned Dana Levi 1 time(s).`,
    );
    expect((await entity("Dana Levi")).aliases).toEqual(["Dana"]);
    expect((await entity("Dana Levi")).mention_count).toBe(2);
    await read("Dana again.", { "Dana again": { mentions: [mention("Dana", "person", { name: "Dana" })] } }, { llm: same });
    expect(same.count("resolution")).toBe(1); // an exact alias now

    // New: someone else.
    const other = new RoutedLlm({ resolution: deciding({ decision: "new" }) });
    await read("Met Dana Katz at the gym.", { gym: { mentions: [mention("Dana Katz", "person", { name: "Dana Katz" })] } }, { llm: other });
    expect((await entities("person")).map((person) => person.name)).toEqual(["Dana Levi", "Dana Katz"]);
    expect(await suggestions()).toEqual([]);

    const [run] = (await runsOf(await findEntry(4), "resolve")).slice(-1);
    expect((run!.output as { decisions: { how: string }[] }).decisions[0]!.how).toBe("new (model)");
    expect([run!.rule_version, run!.model]).toEqual(["resolve@1", "fake-llm"]);
  });

  test("an unclear match is kept under a provisional entity and put to you as a question, once", async () => {
    await read("Coffee with Dana Levi.", { Coffee: { mentions: [mention("Dana Levi", "person", { name: "Dana Levi" })] } }, { on: YESTERDAY });
    const known = await entity("Dana Levi");
    const unsure = new RoutedLlm({ resolution: deciding({ decision: "unclear" }) });

    const { entry } = await read("Dana wants to go sailing.", { sailing: { mentions: [mention("Dana", "person", { name: "Dana", quote: "Dana wants to go sailing." })] } }, { llm: unsure });

    const provisional = await entity("Dana");
    expect(provisional.id).not.toBe(known.id);
    expect((await mentionsOf(provisional.id)).map((row) => row.quote)).toEqual(["Dana wants to go sailing."]); // the mention is not lost
    const [question] = await suggestions();
    expect(question).toMatchObject({
      kind: "question",
      status: "pending",
      title: "Is Dana the same person as Dana Levi?",
      quote: "Dana wants to go sailing.",
      entity_id: provisional.id,
      entry_id: entry.id,
      rule_version: "resolve@1",
    });
    expect(question!.proposal).toEqual({
      title: "Is Dana the same person as Dana Levi?",
      options: [
        { value: `merge:${known.id}`, label: "Yes, the same as Dana Levi" },
        { value: "separate", label: "No, someone else" },
      ],
    });
    expect(question!.moment_id).toBe((await activeMoments(entry))[0]!.id);

    // The next "Dana" is that same provisional Dana: no second question.
    await read("Dana rang.", { rang: { mentions: [mention("Dana", "person", { name: "Dana" })] } }, { llm: unsure });
    expect(await suggestions()).toHaveLength(1);
    expect((await entity("Dana")).mention_count).toBe(2);

    // Answering "the same" is a merge: everything said about the provisional Dana moves over.
    const merged = await mergeEntities(provisional.id, known.id);
    expect([merged.name, merged.aliases, merged.mention_count]).toEqual(["Dana Levi", ["Dana"], 3]);
    expect((await suggestions()).map((row) => row.status)).toEqual(["withdrawn"]); // the question has been answered
  });

  test("a question withdrawn by a correction before you decided it is asked again; one you decided is not", async () => {
    await read("Coffee with Dana Levi.", { Coffee: { mentions: [mention("Dana Levi", "person", { name: "Dana Levi" })] } }, { on: YESTERDAY });
    const llm = new RoutedLlm({ resolution: deciding({ decision: "unclear" }) });
    const { entry } = await read("Dana wants to go sailling.", { "Dana wants": { mentions: [mention("Dana", "person", { name: "Dana" })] } }, { llm });
    const reword = async (text: string) => {
      await correctTranscript(await currentTranscriptOf(await firstAsset(entry)), text);
      await ai.with({ llm }, () => process(entry, { trigger: "correction" }));
    };
    await reword("Dana wants to go sailing.");
    const asked = await suggestions();
    expect(asked.map((row) => [row.status, row.title])).toEqual([
      ["withdrawn", "Is Dana the same person as Dana Levi?"],
      ["pending", "Is Dana the same person as Dana Levi?"],
    ]);
    expect(asked[1]!.proposal).toEqual(asked[0]!.proposal);
    expect(asked[1]!.moment_id).toBe((await activeMoments(entry))[0]!.id);

    await dismissSuggestion(asked[1]!.id);
    await reword("Dana wants to go sailing!");
    expect((await suggestions()).map((row) => row.status)).toEqual(["withdrawn", "dismissed"]);
    // Answered: settled as well.
    await db().updateTable("suggestions").set({ status: "pending", decided_at: null }).where("id", "=", asked[1]!.id).execute();
    await answerSuggestion(asked[1]!.id, "separate");
    await reword("Dana wants to go sailing.");
    expect((await suggestions()).map((row) => row.status)).toEqual(["withdrawn", "accepted"]);
  });

  test("when the model cannot answer or names someone it was not shown, nothing is guessed", async () => {
    await read("Coffee with Dana Levi.", { Coffee: { mentions: [mention("Dana Levi", "person", { name: "Dana Levi" })] } }, { on: YESTERDAY });

    const broken = new RoutedLlm({
      resolution: () => {
        throw new AiError("The model returned something that is not valid JSON");
      },
    });
    const { entry } = await read("Dana rang.", { rang: { mentions: [mention("Dana", "person", { name: "Dana" })] } }, { llm: broken });
    expect(entry.status).toBe("ready");
    expect(await suggestions("pending")).toHaveLength(1);
    expect(((await runsOf(entry, "resolve"))[0]!.output as { model: { failed: string } }).model.failed).toMatch("not valid JSON");

    const inventive = new RoutedLlm({ resolution: deciding(() => ({ decision: "same", entity_id: 999 })) });
    await read("Saw Dan Levi.", { Saw: { mentions: [mention("Dan Levi", "person", { name: "Dan Levi" })] } }, { llm: inventive });
    expect((await entities("person")).map((person) => person.name)).toEqual(["Dana Levi", "Dana", "Dan Levi"]);
    expect(await suggestions("pending")).toHaveLength(2);
  });

  test("an entity you edited keeps the name, aliases and relation you gave it", async () => {
    const mine = await createEntity({ kind: "person", name: "D.", aliases: ["Dana"] });
    await db().updateTable("entities").set({ user_edited_at: new Date() }).where("id", "=", mine.id).execute();

    await read("Lunch with my sister Dana.", { Lunch: { mentions: [mention("my sister", "person", { name: "Dana", relation: "sister", quote: "Lunch with my sister Dana." })] } });

    const after = await db().selectFrom("entities").selectAll().where("id", "=", mine.id).executeTakeFirstOrThrow();
    expect([after.name, after.aliases, after.relation, after.mention_count]).toEqual(["D.", ["Dana"], null, 1]);
    expect(await entities("person")).toHaveLength(1);
  });

  test("a merged entity is never attached to: its survivor is", async () => {
    const levi = await createEntity({ kind: "person", name: "Dana Levi" });
    const dana = await createEntity({ kind: "person", name: "Dana", aliases: ["Dani"] });
    const merged = await mergeEntities(dana.id, levi.id);
    expect(merged.aliases).toEqual(["Dana", "Dani"]);

    const llm = new RoutedLlm();
    await read("Dani and Dana, same person.", { same: { mentions: [mention("Dani", "person", { name: "Dani" }), mention("Dana", "person", { name: "Dana" })] } }, { llm });

    expect(llm.count("resolution")).toBe(0);
    expect((await mentionsOf(levi.id)).map((row) => row.surface)).toEqual(["Dani", "Dana"]);
    expect(await mentionsOf(dana.id)).toEqual([]);
    expect(await entities("person")).toHaveLength(2); // nothing new was created
  });

  test("an unnamed 'my friend' is never taken to be a particular named friend", async () => {
    await read("My friend Tom is visiting.", { visiting: { mentions: [mention("My friend", "person", { name: "Tom", relation: "friend", quote: "My friend Tom is visiting." })] } }, { on: YESTERDAY });
    await read("A night out with my friend.", { "night out": { mentions: [mention("my friend", "person", { relation: "friend" })] } });
    await read("My friend lent me a book.", { lent: { mentions: [mention("My friend", "person", { relation: "friend" })] } });

    const people = await entities("person");
    expect(people.map((person) => [person.name, person.relation, person.mention_count])).toEqual([
      ["Tom", "friend", 1],
      ["My friend", "friend", 2],
    ]);
    expect(people[0]!.aliases).toEqual(["My friend"]); // only because it was said with his name
    expect(await suggestions()).toEqual([]);
  });

  test("interests: the same name however it was phrased, a stem asked about, and offsets into the moment", async () => {
    await read("I want to learn to sail.", { sail: { mentions: [mention("sail", "interest", { name: "sailing", quote: "I want to learn to sail." })] } }, { on: YESTERDAY });
    const llm = new RoutedLlm({ resolution: deciding({ decision: "same" }) });
    const { entry } = await read("Went Sailing on Sunday, then worked on the sails project.", {
      Sunday: { mentions: [mention("Sailing", "interest", { name: "sailing" }), mention("sails", "interest", { name: "sails", quote: "the sails project" })] },
    }, { llm });

    const [sailing] = await entities("interest");
    expect(await entities("interest")).toHaveLength(1);
    expect([sailing!.name, sailing!.aliases, sailing!.mention_count, sailing!.entry_count]).toEqual(["sailing", ["sail", "sails"], 3, 2]);
    expect(llm.count("resolution")).toBe(1); // "sails" resembles "sailing"; "Sailing" is it exactly

    const [moment] = await activeMoments(entry);
    for (const row of (await mentionsOf(sailing!.id)).filter((found) => found.moment_id === moment!.id)) {
      expect(moment!.text.slice(row.start_char!, row.end_char!)).toBe(row.surface);
    }
  });

  test("with an embedding model, a thing close in meaning is offered to the model as a candidate", async () => {
    const llm = new RoutedLlm({ resolution: deciding({ decision: "same" }) });
    await ai.with({ embedding: new FakeEmbedding() }, async () => {
      await read("Booked more boat trips.", { Booked: { mentions: [mention("boat trips", "interest", { name: "boat trips" })] } }, { on: YESTERDAY, llm });
      // Not alike as names, but the same letters to the fake embedder, which is what "close in meaning" is here.
      await read("Another trip boats day.", { Another: { mentions: [mention("trip boats", "interest", { name: "trip boats" })] } }, { llm });
    });

    expect(nameSimilarity("trip boats", "boat trips")).toBeLessThan(0.75);
    expect((await entities("interest")).map((found) => [found.name, found.mention_count])).toEqual([["boat trips", 2]]);
    expect(llm.count("resolution")).toBe(1);
    expect(llm.calls.find((call) => call.name === "resolution")!.input).toContain("boat trips (interest)");
  });

  test("'the journal app' and 'journal app' are the same name, with no model asked", async () => {
    const llm = new RoutedLlm();
    await read("Worked on the journal app.", { Worked: { mentions: [mention("the journal app", "project", { name: "the journal app" })] } }, { on: YESTERDAY, llm });
    await read("The Journal App has a timeline now.", { timeline: { mentions: [mention("The Journal App", "project", { name: "journal app" })] } }, { llm });

    expect((await entities("project")).map((project) => [project.name, project.aliases, project.mention_count])).toEqual([["the journal app", [], 2]]);
    expect(llm.count("resolution")).toBe(0);
  });

  test("how alike two names or two phrases are", () => {
    expect(nameSimilarity("the old port", "Old Port.")).toBe(1);
    expect(nameSimilarity("Dana", "dana ")).toBe(1);
    expect(nameSimilarity("Dana", "Dana Levi")).toBe(0.9);
    expect(nameSimilarity("sailing", "sail")).toBe(0.9);
    expect(nameSimilarity("Dana", "Tom")).toBeLessThan(0.5);
    expect(phraseSimilarity("Email the landlord", "Email the landlord about the heating")).toBeCloseTo(0.9);
    expect(phraseSimilarity("Emailed my landlord", "Email the landlord about the heating")).toBeCloseTo(0.9);
    expect(phraseSimilarity("Call the bank", "Email the landlord about the heating")).toBe(0);
    expect(phraseSimilarity("Run", "Run the quarterly numbers")).toBeLessThan(0.5); // one shared word is not evidence
  });
});

describe("an entry read again, and what waits in the inbox", () => {
  test("a correction withdraws what waits from the old passages, but not the check-in of a reminder", async () => {
    const { entry } = await read("I need to send the form.", { form: { items: [intention("send the form", "I need to send the form", "need")] } });
    const [task] = await suggestions("pending");
    const reminder = await db().insertInto("reminders").values({ title: "Send the form", remind_at: new Date(), status: "converted" }).returning("id").executeTakeFirstOrThrow();
    const checkIn = await db()
      .insertInto("suggestions")
      .values({ kind: "check_in", title: "Send the form", entry_id: entry.id, moment_id: task!.moment_id, extracted_item_id: task!.extracted_item_id, reminder_id: reminder.id, proposal: json({ options: [{ value: "done", label: "Done" }] }), rule_version: "reminders@1" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await correctTranscript(await currentTranscriptOf(await firstAsset(entry)), "It rained.");
    await ai.with({ llm: new RoutedLlm() }, () => process(entry, { trigger: "correction" }));
    expect((await suggestions()).map((row) => [row.kind, row.status])).toEqual([["task", "withdrawn"], ["check_in", "pending"]]);
    await answerSuggestion(checkIn.id, "done");
    expect((await db().selectFrom("reminders").select("status").where("id", "=", reminder.id).executeTakeFirstOrThrow()).status).toBe("acknowledged");
  });

  test("a reminder's day is the owner's day, not the day it is in UTC", async () => {
    const owner = await createOwner();
    const zone = "America/New_York";
    await db().updateTable("users").set({ time_zone: zone }).where("id", "=", owner.user.id).execute();
    const day = addDays(dayIn(zone), 2);
    // Nine in the evening there is the next day in UTC.
    await db()
      .insertInto("suggestions")
      .values({ kind: "reminder", title: "Call the bank", proposal: json({ title: "Call the bank", remind_at: instantIn(zone, day, "21:00").toISOString() }), rule_version: "propose@4" })
      .execute();
    const on = (date: string) => ({ bank: { items: [intention("call the bank", "call the bank", "plan", { when: when({ words: "then", day: "date", date_text: date }) })] } });
    const same = await read("I'll call the bank then.", on(day), { on: dayIn(zone) });
    expect(((await runsOf(same.entry, "propose"))[0]!.output as { skipped: { reason: string }[] }).skipped.map((row) => row.reason)).toEqual(["already waiting in the inbox"]);
    await read("Then I'll call the bank.", on(addDays(day, 1)), { on: dayIn(zone) });
    expect((await suggestions("pending")).map((row) => row.kind)).toEqual(["reminder", "schedule_block"]);
  });
});

describe("connect: links, counts and summary sheets", () => {
  const together = {
    mentions: [mention("Dana", "person", { name: "Dana", quote: "Dana and I went sailing." }), mention("sailing", "interest", { name: "sailing", quote: "Dana and I went sailing." })],
  };

  test("entities mentioned in the same moment are linked, with counts and a strength that follow the mentions", async () => {
    const first = await read("Dana and I went sailing.", { "went sailing": together }, { on: "2026-11-01" });
    await read("Dana called.", { called: { mentions: [mention("Dana", "person", { name: "Dana" })] } }, { on: "2026-11-10" });

    const dana = await entity("Dana");
    const sailing = await entity("sailing");
    expect([dana.mention_count, dana.entry_count, dana.first_seen_on, dana.last_seen_on]).toEqual([2, 2, "2026-11-01", "2026-11-10"]);
    expect([sailing.mention_count, sailing.entry_count, sailing.first_seen_on, sailing.last_seen_on]).toEqual([1, 1, "2026-11-01", "2026-11-01"]);

    const link = async () => db().selectFrom("links").selectAll().executeTakeFirstOrThrow();
    // One moment has both; two moments have either: strength 1/2.
    expect(await link()).toMatchObject({ a_type: "entity", a_id: dana.id, b_type: "entity", b_id: sailing.id, together_count: 1, strength: 0.5, last_seen_on: "2026-11-01" });

    const [run] = (await runsOf(first.entry, "connect")).filter((made) => (made.input as { step: string }).step === "links");
    expect(run!.rule_version).toBe("connect@2");
    expect((run!.output as { links: unknown[] }).links).toEqual([{ a_id: dana.id, b_id: sailing.id, strength: 1, together_count: 1 }]);

    // An archived entry's mentions stop counting, and count again when it is brought back.
    const archived = await setArchived(await findEntry(first.entry.id), true);
    expect([(await entity("Dana")).mention_count, (await entity("sailing")).mention_count, (await entity("sailing")).first_seen_on]).toEqual([1, 0, null]);
    expect(await link()).toMatchObject({ together_count: 0, strength: 0 });
    await setArchived(archived, false);
    expect([(await entity("Dana")).mention_count, (await link()).strength]).toEqual([2, 0.5]);
  });

  test("a sheet is written again when a correction changes what was said, though not how often", async () => {
    const llm = new RoutedLlm();
    const { entry } = await read("Dana moved to Rome.", { Dana: { mentions: [mention("Dana", "person", { name: "Dana", quote: "Dana moved to Rome." })] } }, { llm });
    expect(llm.count("summaries")).toBe(1);
    const reword = async (text: string, found: Record<string, Found>) => {
      llm.handlers.extraction = extracting(found);
      await correctTranscript(await currentTranscriptOf(await firstAsset(entry)), text);
      await ai.with({ llm }, () => process(entry, { trigger: "correction" }));
    };
    const berlin = { Dana: { mentions: [mention("Dana", "person", { name: "Dana", quote: "Dana moved to Berlin." })] } };
    await reword("Dana moved to Berlin.", berlin);
    expect(llm.count("summaries")).toBe(2);
    expect(llm.calls.filter((call) => call.name === "summaries")[1]!.input).toContain("Berlin");

    // Read again with nothing changed about her: no call.
    await ai.with({ llm }, () => process(entry));
    await ai.with({ llm }, () => process(entry, { force: ["extract", "resolve"] }));
    await reword("Dana moved to Berlin. It rained.", berlin);
    expect(llm.count("summaries")).toBe(2);

    // A sheet written before what it was written from was recorded: once more after a correction, then not again.
    await db().updateTable("pipeline_runs").set({ output: sql`output - 'said'` }).where("pass", "=", "connect").execute();
    await reword("Dana moved to Paris.", { Dana: { mentions: [mention("Dana", "person", { name: "Dana", quote: "Dana moved to Paris." })] } });
    await ai.with({ llm }, () => process(entry));
    expect(llm.count("summaries")).toBe(3);
  });

  test("a sheet is written when an entity gains mentions, and not again until it gains more", async () => {
    const llm = new RoutedLlm();
    const first = await read("Dana and I went sailing.", { "went sailing": together }, { on: YESTERDAY, llm });

    expect((await entity("Dana")).summary).toBe("You have mentioned Dana 1 time(s).");
    expect((await entity("Dana")).summary_rule_version).toBe("connect@2");
    const sheets = (await runsOf(first.entry, "connect")).find((run) => (run.input as { step: string }).step === "summaries")!;
    expect((sheets.output as { summaries: unknown[] }).summaries).toEqual([
      { entity_id: 1, mention_count: 1, summary: "You have mentioned Dana 1 time(s)." },
      { entity_id: 2, mention_count: 1, summary: "You have mentioned sailing 1 time(s)." },
    ]);
    expect(llm.calls.find((call) => call.name === "summaries")!.input).toContain(`Entity 1: Dana (person)\n  - ${YESTERDAY}: "Dana and I went sailing."`);

    // Running the entry again changes nothing: no new mentions, no new sheet, no new links run.
    await ai.with({ llm }, () => process(first.entry));
    expect(llm.count("summaries")).toBe(1);
    expect(await passes(first.entry)).toEqual(["normalize:succeeded", "segment:succeeded", "extract:succeeded", "resolve:succeeded", "connect:embed:skipped", "connect:links:succeeded", "connect:summaries:succeeded"]);

    // Dana gains a mention; sailing does not.
    await read("Dana called.", { called: { mentions: [mention("Dana", "person", { name: "Dana" })] } }, { llm });
    expect((await entity("Dana")).summary).toBe("You have mentioned Dana 2 time(s).");
    expect((await entity("sailing")).summary).toBe("You have mentioned sailing 1 time(s).");
    expect(llm.calls.filter((call) => call.name === "summaries")[1]!.input).not.toContain("sailing (interest)");
  });

  test("with no language model there are no sheets", async () => {
    const { entry } = await read("Dana and I went sailing.", { "went sailing": together }, { llm: new RoutedLlm({ summaries: () => ({ summaries: [] }) }) });
    expect((await entity("Dana")).summary).toBeNull();
    expect(await summarise(entry.id, { trigger: "rerun", versions: {} })).toBeNull(); // no model configured here
    expect((await entity("Dana")).summary).toBeNull();
  });
});

describe("extract@2: dates said in an entry", () => {
  const whenSchema = (schema: unknown) =>
    (schema as { properties: { extractions: { items: { properties: { items: { items: { properties: { when: { properties: Record<string, unknown>; required: string[] } } } } } } } } }).properties.extractions.items.properties.items.items
      .properties.when;

  test("the model gets its instructions, the entry's own date, and a way to say 'before'", async () => {
    const written = addDays(TODAY, -3);
    const llm = new RoutedLlm({ extraction: extracting({}) });
    const entry = await ai.with({ llm }, async () => process(await textEntry("I'll call the landlord tomorrow morning.", written), { versions: { extract: 2 } }));
    const call = llm.calls.find((made) => made.name === "extraction")!;
    const rulebook = await db().selectFrom("rulebooks").selectAll().where("pass", "=", "extract").where("version", "=", 2).executeTakeFirstOrThrow();
    expect(call.instructions).toBe(rulebook.instructions);
    expect(call.instructions).toMatch(/entry date/i);
    expect(call.instructions).toMatch(/before/);
    // Relative words are counted from the day the entry is about, not the day it was read.
    expect(call.input).toContain(`Entry date: ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][new Date(`${written}T00:00:00Z`).getUTCDay()]} ${written}`);
    const schema = whenSchema(call.schema);
    expect(schema.properties).toHaveProperty("before", { type: "boolean" });
    expect(schema.required).toContain("before");
    expect((await runsOf(entry, "extract"))[0]!.rule_version).toBe("extract@2");
  });

  test("extract@1 is asked in exactly its own shape, and extract@2 in the same with 'before' added", async () => {
    // A copy of the extraction schema as it was before extract@2 (commit 4d4b8a9).
    const frozen = JSON.parse(readFileSync(path.join(apiRoot(), "test/support/extraction-schema-v1.json"), "utf8"));
    const entry = await textEntry("I'll call the landlord tomorrow morning.", TODAY);
    const llm = new RoutedLlm();
    await ai.with({ llm }, () => process(entry, { versions: { extract: 1 } }));
    const call = llm.calls.find((made) => made.name === "extraction")!;
    expect(JSON.parse(JSON.stringify(call.schema))).toEqual(frozen);

    const withBefore = structuredClone(frozen);
    const when = whenSchema(withBefore);
    when.properties.before = { type: "boolean" };
    when.required.push("before");
    expect(JSON.parse(JSON.stringify(EXTRACTION_SCHEMA_WITH_BEFORE))).toEqual(withBefore);
    expect((await runsOf(entry, "extract"))[0]!.rule_version).toBe("extract@1");
  });

  test("'before' is kept with the date words and resolved to the day before", async () => {
    const birthday = addDays(TODAY, 16);
    const { entry } = await read("I need to buy Dana the blue scarf before her birthday.", {
      scarf: { items: [intention("Buy Dana the blue scarf", "I need to buy Dana the blue scarf before her birthday", "need", { when: when({ words: "before her birthday", day: "date", date_text: birthday, deadline: true, before: true }) })] },
    });
    const [row] = await itemsOf(entry);
    expect((row!.details as { when: { before: boolean } }).when.before).toBe(true);
    expect((row!.details as { resolved: unknown }).resolved).toEqual({ date: addDays(birthday, -1), time: null, part_of_day: null, deadline: true, precision: "day" });
  });

  test("the plan-dates fixture for the live check comes out right when the model classifies it as asked", async () => {
    const fixture = JSON.parse(readFileSync(path.join(apiRoot(), "../app/e2e/plan-dates.json"), "utf8")) as {
      entry_days_ago: number;
      birthday_days_after_entry: number;
      lines: string[];
      expect: { line: number; model_when: Record<string, unknown>; suggestion: { kind: string; due_days_after_entry: number; notes?: string } }[];
    };
    const written = addDays(TODAY, -fixture.entry_days_ago);
    const birthday = addDays(written, fixture.birthday_days_after_entry);
    const monthName = new Date(`${birthday}T00:00:00Z`).toLocaleString("en-GB", { month: "long", timeZone: "UTC" });
    const lines = fixture.lines.map((line) => line.replace("{birthday}", `${Number(birthday.slice(8))} ${monthName}`));
    const sentences = lines.map((line) => line.split(/(?<=\.) /).find((sentence) => /tomorrow|before/.test(sentence))!.replace(/\.$/, ""));

    const answers: Record<string, Found> = {};
    fixture.expect.forEach((expected, index) => {
      const quote = sentences[expected.line]!;
      const extra = expected.model_when.day === "date" ? { date_text: birthday.slice(5) } : {};
      const commitment = /^I'll/.test(quote) ? "plan" : "need";
      answers[quote] = { items: [intention(`Item ${index}`, quote, commitment, { when: when({ words: quote, ...expected.model_when, ...extra }) })] };
    });
    await read(lines.join(" "), answers, { on: written });

    const made = await suggestions("pending");
    expect(made).toHaveLength(fixture.expect.length);
    fixture.expect.forEach((expected, index) => {
      const row = made[index]!;
      const proposal = row.proposal as { due_on: string | null; notes: string | null };
      expect(row.kind).toBe(expected.suggestion.kind);
      expect(row.quote).toBe(sentences[expected.line]);
      expect(proposal.due_on).toBe(addDays(written, expected.suggestion.due_days_after_entry));
      expect(proposal.due_on).not.toBe(birthday);
      if (expected.suggestion.notes) expect(proposal.notes).toBe(expected.suggestion.notes);
    });
  });
});

describe("propose: from what you said you intend to the inbox", () => {
  test("each kind of intention becomes the right kind of suggestion, and the morning plan is a set of schedule items for the day", async () => {
    const owner = await createOwner();
    await db().updateTable("users").set({ time_zone: "America/Los_Angeles" }).where("id", "=", owner.user.id).execute();
    const today = dayIn("America/Los_Angeles");
    const tomorrow = addDays(today, 1);

    const plan =
      "This morning I'm going for a run, and this afternoon I'll finish the report. At 15:00 tomorrow I'm calling the bank. " +
      "I should email the landlord about the heating tomorrow. I need to renew my passport by the end of the month. " +
      "Remind me to call my sister tomorrow at 6. I told Aviv I'd send him the photos. I keep meaning to fix the bike. " +
      "I'd love to learn to sail one day. Maybe I'll repaint the hallway.";
    const { entry } = await read(
      plan,
      {
        "going for a run": {
          items: [
            intention("Go for a run", "This morning I'm going for a run", "plan", { when: when({ words: "This morning", day: "today", part_of_day: "morning" }) }),
            intention("Finish the report", "this afternoon I'll finish the report", "plan", { when: when({ words: "this afternoon", day: "today", part_of_day: "afternoon" }) }),
            intention("Call the bank", "At 15:00 tomorrow I'm calling the bank", "plan", { when: when({ words: "At 15:00 tomorrow", day: "tomorrow", time: "15:00" }) }),
            intention("Email the landlord about the heating", "I should email the landlord about the heating tomorrow", "need", { when: when({ words: "tomorrow", day: "tomorrow" }) }),
            intention("Renew my passport", "I need to renew my passport by the end of the month", "need", { when: when({ words: "by the end of the month", day: "this_month", deadline: true }) }),
            intention("Call my sister", "Remind me to call my sister tomorrow at 6", "reminder_request", { when: when({ words: "tomorrow at 6", day: "tomorrow", time: "18:00" }) }),
            intention("Send Aviv the photos", "I told Aviv I'd send him the photos", "promise", { person: "Aviv" }),
          ],
        },
        // The entry is long enough to be split in two; these are in its second moment.
        "fix the bike": {
          items: [
            intention("Fix the bike", "I keep meaning to fix the bike", "need"),
            intention("Learn to sail", "I'd love to learn to sail one day", "wish", { first_step: "Look up sailing schools nearby" }),
            intention("Repaint the hallway", "Maybe I'll repaint the hallway", "plan", { strength: "weak" }),
          ],
        },
      },
      { on: today },
    );

    const made = await suggestions("pending");
    const monthEnd = `${today.slice(0, 8)}${new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate()}`;
    expect(made.map((row) => [row.kind, row.title, row.proposal])).toEqual([
      ["schedule_block", "Go for a run", { title: "Go for a run", date: today, start_time: null, end_time: null, part_of_day: "morning" }],
      ["schedule_block", "Finish the report", { title: "Finish the report", date: today, start_time: null, end_time: null, part_of_day: "afternoon" }],
      ["schedule_block", "Call the bank", { title: "Call the bank", date: tomorrow, start_time: "15:00", end_time: null, part_of_day: null }],
      ["task", "Email the landlord about the heating", { title: "Email the landlord about the heating", due_on: tomorrow, notes: null }],
      ["task", "Renew my passport", { title: "Renew my passport", due_on: monthEnd, notes: null }],
      // Six in the evening where the owner lives, as an instant.
      ["reminder", "Call my sister", { title: "Call my sister", remind_at: instantIn("America/Los_Angeles", tomorrow, "18:00").toISOString() }],
      // A promise with no day said: a nudge the next morning.
      ["reminder", "Send Aviv the photos", { title: "Send Aviv the photos", remind_at: instantIn("America/Los_Angeles", tomorrow, "09:00").toISOString() }],
      ["task", "Fix the bike", { title: "Fix the bike", due_on: null, notes: null }],
    ]);
    for (const row of made) {
      expect([row.status, row.rule_version, row.entry_id, row.edited, row.decision]).toEqual(["pending", "propose@4", entry.id, false, null]);
      expect(plan).toContain(row.quote); // the words that triggered it
      expect(row.extracted_item_id).not.toBeNull();
    }
    // The plan for a day: the pending schedule items dated that day, from one entry.
    expect(made.filter((row) => row.kind === "schedule_block" && (row.proposal as { date: string }).date === today).map((row) => row.title)).toEqual(["Go for a run", "Finish the report"]);

    const [run] = await runsOf(entry, "propose");
    const output = run!.output as { item_ids: number[]; proposed: unknown[]; skipped: { text: string; reason: string }[] };
    expect([run!.status, output.item_ids.length, output.proposed.length]).toEqual(["succeeded", 10, 8]);
    expect(output.skipped.map((skipped) => [skipped.text, skipped.reason])).toEqual([
      ["Learn to sail", "a wish: counted toward a goal, not a task"],
      ["Repaint the hallway", "said in passing"],
    ]);
    expect((run!.input as { time_zone: string; today: string }).time_zone).toBe("America/Los_Angeles");
    expect(await db().selectFrom("tasks").selectAll().execute()).toEqual([]); // nothing becomes a task until you accept it
  });

  test("a day that has passed, a reminder with no time, and an old entry", async () => {
    const found = {
      heating: {
        items: [
          intention("Email the landlord", "I should email the landlord tomorrow", "need", { when: when({ words: "tomorrow", day: "tomorrow" }) }),
          intention("Go to the market", "Tomorrow I'll go to the market", "plan", { when: when({ words: "Tomorrow", day: "tomorrow" }) }),
          intention("Water the plants", "remind me to water the plants", "reminder_request"),
        ],
      },
    };
    const text = "The heating again. I should email the landlord tomorrow. Tomorrow I'll go to the market. And remind me to water the plants.";

    // Written three days ago: "tomorrow" has passed, but it was still the day meant, so it stays on the task.
    const { entry } = await read(text, found, { on: addDays(TODAY, -3) });
    const dayMeant = addDays(TODAY, -2);
    expect((await suggestions("pending")).map((row) => [row.kind, row.title, (row.proposal as { due_on?: string | null }).due_on ?? null])).toEqual([
      ["task", "Email the landlord", dayMeant], // still worth doing, and overdue since that day
      ["task", "Go to the market", dayMeant], // too late for the schedule: a task due that day
      ["task", "Water the plants", null], // nothing to ring a bell at
    ]);
    expect(((await runsOf(entry, "propose"))[0]!.output as { skipped: unknown[] }).skipped).toEqual([]);

    // An entry from two months ago proposes nothing, so importing old entries does not flood the inbox.
    const old = await read(text.replace("heating", "heating, long ago"), found, { on: addDays(TODAY, -60) });
    expect(await suggestions("pending")).toHaveLength(3);
    const skipped = ((await runsOf(old.entry, "propose"))[0]!.output as { skipped: { reason: string }[] }).skipped;
    expect(skipped.map((row) => row.reason)).toEqual(Array(3).fill("the entry is more than 14 days old"));
  });

  test("a page written days ago keeps the day and part of the day it meant", async () => {
    // A page dated three days ago, read today: "tomorrow morning" was the morning after it was written.
    const written = addDays(TODAY, -3);
    const text = "The heating cut out again. I'll call the landlord about the heating tomorrow morning. I need to ring the plumber tomorrow afternoon.";
    const { entry } = await read(
      text,
      {
        heating: {
          items: [
            intention("Call the landlord about the heating", "I'll call the landlord about the heating tomorrow morning", "plan", { when: when({ words: "tomorrow morning", day: "tomorrow", part_of_day: "morning" }) }),
            intention("Ring the plumber", "I need to ring the plumber tomorrow afternoon", "need", { when: when({ words: "tomorrow afternoon", day: "tomorrow", part_of_day: "afternoon" }) }),
          ],
        },
      },
      { on: written },
    );
    expect((await suggestions("pending")).map((row) => [row.kind, row.title, row.proposal, row.rule_version])).toEqual([
      ["task", "Call the landlord about the heating", { title: "Call the landlord about the heating", due_on: addDays(written, 1), notes: "In the morning" }, "propose@4"],
      ["task", "Ring the plumber", { title: "Ring the plumber", due_on: addDays(written, 1), notes: "In the afternoon" }, "propose@4"],
    ]);
    expect((await runsOf(entry, "propose"))[0]!.rule_version).toBe("propose@4");
  });

  test("something to be done before an event is a task due before it, never planned on the event's day", async () => {
    const birthday = addDays(TODAY, 16);
    const friday = addDays(TODAY, ((5 - new Date(`${TODAY}T00:00:00Z`).getUTCDay() + 7) % 7) || 7);
    const text = "Dana's birthday is coming. I'll buy Dana the blue scarf before her birthday. I'll finish the report by Friday. I need to book the venue before the party.";
    await read(text, {
      birthday: {
        items: [
          intention("Buy Dana the blue scarf", "I'll buy Dana the blue scarf before her birthday", "plan", { person: "Dana", when: when({ words: "before her birthday", day: "date", date_text: birthday, deadline: true, before: true }) }),
          intention("Finish the report", "I'll finish the report by Friday", "plan", { when: when({ words: "by Friday", day: "friday", deadline: true }) }),
          intention("Book the venue", "I need to book the venue before the party", "need", { when: when({ words: "before the party", day: "date", date_text: birthday, deadline: true, before: true }) }),
        ],
      },
    });
    expect((await suggestions("pending")).map((row) => [row.kind, row.title, row.proposal])).toEqual([
      ["task", "Buy Dana the blue scarf", { title: "Buy Dana the blue scarf", due_on: addDays(birthday, -1), notes: null }],
      ["task", "Finish the report", { title: "Finish the report", due_on: friday, notes: null }],
      ["task", "Book the venue", { title: "Book the venue", due_on: addDays(birthday, -1), notes: null }],
    ]);
  });

  test("a deadline with a clock time keeps its time: a schedule item for a plan, a reminder for a need", async () => {
    const friday = addDays(TODAY, ((5 - new Date(`${TODAY}T00:00:00Z`).getUTCDay() + 7) % 7) || 7);
    const text = "By 6pm tomorrow I'll be at the station. I need to call the bank by 3 tomorrow. I need to drop off the keys before 6 on Friday.";
    await read(text, {
      station: {
        items: [
          intention("Be at the station", "By 6pm tomorrow I'll be at the station", "plan", { when: when({ words: "By 6pm tomorrow", day: "tomorrow", time: "18:00", deadline: true }) }),
          intention("Call the bank", "I need to call the bank by 3 tomorrow", "need", { when: when({ words: "by 3 tomorrow", day: "tomorrow", time: "15:00", deadline: true }) }),
          intention("Drop off the keys", "I need to drop off the keys before 6 on Friday", "need", { when: when({ words: "before 6 on Friday", day: "friday", time: "18:00", deadline: true, before: true }) }),
        ],
      },
    });
    expect((await suggestions("pending")).map((row) => [row.kind, row.title, row.proposal])).toEqual([
      ["schedule_block", "Be at the station", { title: "Be at the station", date: TOMORROW, start_time: "18:00", end_time: null, part_of_day: null }],
      ["reminder", "Call the bank", { title: "Call the bank", remind_at: instantIn("UTC", TOMORROW, "15:00").toISOString() }],
      ["reminder", "Drop off the keys", { title: "Drop off the keys", remind_at: instantIn("UTC", friday, "18:00").toISOString() }],
    ]);
  });

  test("a passed day keeps its date only for a few days, and never for an appointment at a time", async () => {
    const found = {
      Aviv: {
        items: [
          intention("Meet Aviv", "Tomorrow at 9 I'm meeting Aviv", "plan", { when: when({ words: "Tomorrow at 9", day: "tomorrow", time: "09:00" }) }),
          intention("Email the landlord", "I need to email the landlord tomorrow", "need", { when: when({ words: "tomorrow", day: "tomorrow" }) }),
          intention("Go to the market", "tomorrow I'll go to the market", "plan", { when: when({ words: "tomorrow", day: "tomorrow" }) }),
        ],
      },
    };
    const text = "Tomorrow at 9 I'm meeting Aviv. I need to email the landlord tomorrow, and tomorrow I'll go to the market.";

    // Two days ago: the appointment is over, the things to do are overdue since yesterday.
    const recent = await read(text, found, { on: addDays(TODAY, -2) });
    expect((await suggestions("pending")).map((row) => [row.kind, row.title, (row.proposal as { due_on?: string | null }).due_on])).toEqual([
      ["task", "Email the landlord", YESTERDAY],
      ["task", "Go to the market", YESTERDAY],
    ]);
    expect(((await runsOf(recent.entry, "propose"))[0]!.output as { skipped: { text: string; reason: string }[] }).skipped).toMatchObject([{ text: "Meet Aviv", reason: "that day has passed" }]);

    // Ten days ago: beyond past_day_max_days, a passed day is dropped as in v1.
    await db().updateTable("suggestions").set({ status: "dismissed", decided_at: new Date() }).execute();
    const old = await read(text.replace("Aviv", "Aviv again"), {
      "Aviv again": { items: [intention("Ring the plumber", "I need to email the landlord tomorrow", "need", { when: when({ words: "tomorrow", day: "tomorrow" }) }), intention("Walk to the harbour", "tomorrow I'll go to the market", "plan", { when: when({ words: "tomorrow", day: "tomorrow" }) })] },
    }, { on: addDays(TODAY, -10) });
    expect((await suggestions("pending")).map((row) => [row.kind, row.title, (row.proposal as { due_on?: string | null }).due_on])).toEqual([["task", "Ring the plumber", null]]);
    expect(((await runsOf(old.entry, "propose"))[0]!.output as { skipped: { reason: string }[] }).skipped.map((skipped) => skipped.reason)).toEqual(["that day has passed"]);
  });

  test("entries proposed under propose@1 keep its rules: a passed day loses its date, and a deadline plan goes on the schedule", async () => {
    const text = "I should email the landlord tomorrow. Tomorrow I'll go to the market. I'll finish the report by Friday.";
    const entry = await textEntry(text, addDays(TODAY, -3));
    const llm = new RoutedLlm({
      extraction: extracting({
        landlord: {
          items: [
            intention("Email the landlord", "I should email the landlord tomorrow", "need", { when: when({ words: "tomorrow", day: "tomorrow" }) }),
            intention("Go to the market", "Tomorrow I'll go to the market", "plan", { when: when({ words: "Tomorrow", day: "tomorrow" }) }),
            intention("Finish the report", "I'll finish the report by Friday", "plan", { when: when({ words: "by Friday", day: "date", date_text: addDays(TODAY, 4), deadline: true }) }),
          ],
        },
      }),
    });
    await ai.with({ llm }, () => process(entry, { versions: { propose: 1 } }));
    expect((await suggestions("pending")).map((row) => [row.kind, row.title, row.rule_version, (row.proposal as { due_on?: string | null; date?: string }).due_on ?? (row.proposal as { date?: string }).date ?? null])).toEqual([
      ["task", "Email the landlord", "propose@1", null],
      ["schedule_block", "Finish the report", "propose@1", addDays(TODAY, 4)],
    ]);
    expect(((await runsOf(entry, "propose"))[0]!.output as { skipped: { reason: string }[] }).skipped.map((skipped) => skipped.reason)).toEqual(["that day has passed"]);
  });

  test("nothing is proposed twice: not while it waits, not after you decided, not when it is already a task", async () => {
    const said = (phrase: string, action: string) => ({ [phrase]: { items: [intention(action, phrase, "need")] } });

    await read("I should email the landlord about the heating.", said("I should email the landlord about the heating", "Email the landlord about the heating"), { on: YESTERDAY });
    expect(await suggestions("pending")).toHaveLength(1);

    // Said again the next day, in other words: it is already waiting.
    const again = await read("Still need to email my landlord.", said("Still need to email my landlord", "Email my landlord"));
    expect(await suggestions()).toHaveLength(1);
    expect(((await runsOf(again.entry, "propose"))[0]!.output as { skipped: { reason: string }[] }).skipped[0]!.reason).toBe("already waiting in the inbox");

    // Dismissed: it is not proposed again.
    await db().updateTable("suggestions").set({ status: "dismissed", decided_at: new Date() }).execute();
    const third = await read("I really must email the landlord.", said("I really must email the landlord", "Email the landlord"));
    expect(await suggestions()).toHaveLength(1);
    expect(((await runsOf(third.entry, "propose"))[0]!.output as { skipped: { reason: string }[] }).skipped[0]!.reason).toBe("already dismissed before");

    // An open task that says the same thing.
    await db().insertInto("tasks").values({ title: "Book the dentist" }).execute();
    const dentist = await read("I need to book a dentist appointment.", said("I need to book a dentist appointment", "Book a dentist appointment"));
    expect(await suggestions()).toHaveLength(1);
    expect(((await runsOf(dentist.entry, "propose"))[0]!.output as { skipped: { reason: string }[] }).skipped[0]!.reason).toBe("already an open task");

    // The same run for a different day is a different thing.
    const run = (day: string) => ({ items: [intention("Go for a run", "I'll go for a run", "plan", { when: when({ day }) })] });
    await read("Today I'll go for a run.", { "I'll go for a run": run("today") });
    await read("Tomorrow I'll go for a run.", { "I'll go for a run": run("tomorrow") });
    await read("And today I'll go for a run, really.", { "I'll go for a run": run("today") });
    expect((await suggestions("pending")).map((row) => (row.proposal as { date: string }).date)).toEqual([TODAY, TOMORROW]);
  });

  test("a wish that keeps coming back becomes one goal suggestion, with a first step", async () => {
    const wish = (words: string) => ({
      [words]: {
        mentions: [mention("sail", "interest", { name: "sailing", quote: words })],
        items: [intention("Learn to sail", words, "wish", { first_step: "Look up sailing schools nearby" })],
      },
    });

    await read("I want to learn to sail.", wish("I want to learn to sail"), { on: addDays(TODAY, -20) });
    await read("Still thinking I'd love to learn to sail.", wish("I'd love to learn to sail"), { on: addDays(TODAY, -9) });
    expect(await suggestions()).toEqual([]); // twice is not yet a pattern

    const third = await read("One day I will learn to sail, I want to.", wish("learn to sail, I want to"));
    const sailing = await entity("sailing");
    const [goal] = await suggestions();
    expect(goal).toMatchObject({ kind: "goal", status: "pending", title: "Learn to sail", entity_id: sailing.id, entry_id: third.entry.id, quote: "learn to sail, I want to" });
    expect(goal!.proposal).toEqual({ title: "Learn to sail", first_step: "Look up sailing schools nearby" });

    // Proposed once per interest, whatever you decide.
    await db().updateTable("suggestions").set({ status: "dismissed", decided_at: new Date() }).execute();
    await read("I do want to learn to sail.", wish("I do want to learn to sail"));
    expect(await suggestions()).toHaveLength(1);
  });
});

describe("the evening match", () => {
  const evening = "Sent the landlord that email about the heating. Went for a run before work. Started on the tax return.";
  const found = {
    "Sent the landlord": {
      items: [
        item("accomplishment", "Sent the landlord the email about the heating", "Sent the landlord that email about the heating", { tense: "past" }),
        item("event", "Went for a run before work", "Went for a run before work", { tense: "past" }),
        item("accomplishment", "Started on the tax return", "Started on the tax return", { tense: "past" }),
      ],
    },
  };
  const listed = async () => {
    const task = await db().insertInto("tasks").values({ title: "Email the landlord about the heating", due_on: TODAY }).returningAll().executeTakeFirstOrThrow();
    const taxes = await db().insertInto("tasks").values({ title: "Do the tax return" }).returningAll().executeTakeFirstOrThrow();
    const run = await db().insertInto("events").values({ title: "Go for a run", date: TODAY, part_of_day: "morning" }).returningAll().executeTakeFirstOrThrow();
    return { task, taxes, run };
  };

  test("what the entry certainly says got done is marked done, pointing at the passage that says so", async () => {
    const { task, taxes, run } = await listed();
    const llm = new RoutedLlm({
      done_match: matching({
        "Sent the landlord": [{ target: `task:${task.id}` }],
        "Went for a run": [{ target: `event:${run.id}` }],
        "Started on the tax return": [{ target: `task:${taxes.id}`, certainty: "probable" }], // starting is not finishing
      }),
    });
    const { entry } = await read(evening, found, { llm });
    const [moment] = await activeMoments(entry);

    const tasks = await db().selectFrom("tasks").selectAll().orderBy("id").execute();
    expect(tasks[0]).toMatchObject({ status: "done", done_source: "journal", done_moment_id: moment!.id });
    expect(tasks[0]!.done_at).not.toBeNull();
    expect(tasks[1]).toMatchObject({ status: "open", done_source: null, done_moment_id: null });
    expect(await db().selectFrom("events").selectAll().executeTakeFirstOrThrow()).toMatchObject({ status: "done", done_source: "journal", done_moment_id: moment!.id });

    expect(llm.calls.find((call) => call.name === "done_match")!.input).toContain(`task:${taxes.id} - Do the tax return (no due date)\ntask:${task.id} - Email the landlord about the heating (due ${TODAY})\nevent:${run.id} - Go for a run (${TODAY} morning)`);
    const [proposeRun] = await runsOf(entry, "propose");
    const match = (proposeRun!.output as { evening_match: { checked: number; matched: { target: string; title: string }[]; not_matched: { target: string; why_not: string }[] } }).evening_match;
    expect(match.checked).toBe(3);
    expect(match.matched.map((made) => [made.target, made.title])).toEqual([
      [`task:${task.id}`, "Email the landlord about the heating"],
      [`event:${run.id}`, "Go for a run"],
    ]);
    expect(match.not_matched).toEqual([{ item_id: 3, target: `task:${taxes.id}`, certainty: "probable", why_not: "not certain" }]);
    expect([proposeRun!.model, Number(proposeRun!.cost_usd)]).toEqual(["fake-llm", 0.003]);

    // Running it again matches nothing twice.
    await ai.with({ llm }, () => process(entry));
    expect(llm.count("done_match")).toBe(1);
  });

  test("an ambiguous match changes nothing", async () => {
    const { task, taxes, run } = await listed();
    const other = await db().insertInto("tasks").values({ title: "Email the landlord about the lease" }).returningAll().executeTakeFirstOrThrow();
    const llm = new RoutedLlm({
      done_match: matching({
        "Sent the landlord": [{ target: `task:${task.id}` }, { target: `task:${other.id}` }], // it could be either email
        "Went for a run": [{ target: `task:${taxes.id}` }], // "certain", yet they share no words
        "Started on the tax return": [{ target: "task:999" }], // not on the list
      }),
    });
    const { entry } = await read(evening, found, { llm });

    expect((await db().selectFrom("tasks").select("status").execute()).map((row) => row.status)).toEqual(["open", "open", "open"]);
    expect((await db().selectFrom("events").select("status").where("id", "=", run.id).executeTakeFirstOrThrow()).status).toBe("planned");
    const match = ((await runsOf(entry, "propose"))[0]!.output as { evening_match: { matched: unknown[]; not_matched: { why_not: string }[] } }).evening_match;
    expect(match.matched).toEqual([]);
    expect(match.not_matched.map((row) => row.why_not)).toEqual(["matched more than one item", "matched more than one item", "shares too few words with it"]);
  });

  test("an entry about an earlier day cannot complete a task made since, and an old entry completes nothing", async () => {
    const { task } = await listed(); // made today
    const llm = new RoutedLlm({ done_match: matching({ "": [{ target: `task:${task.id}` }] }) });

    const yesterday = await read(evening, found, { on: YESTERDAY, llm });
    expect(llm.count("done_match")).toBe(0); // only the plan for today is on the list, and it is not yesterday's
    expect(((await runsOf(yesterday.entry, "propose"))[0]!.output as { evening_match: { reason: string } }).evening_match.reason).toBe("nothing open to match against");

    await db().updateTable("tasks").set({ created_at: new Date(Date.now() - 40 * 86_400_000) }).execute();
    const old = await read(`${evening} Long ago.`, found, { on: addDays(TODAY, -30), llm });
    expect(llm.count("done_match")).toBe(0);
    expect(((await runsOf(old.entry, "propose"))[0]!.output as { evening_match: { reason: string } }).evening_match.reason).toBe("the entry is more than 14 days old");
    expect((await db().selectFrom("tasks").select("status").execute()).every((row) => row.status === "open")).toBe(true);
  });

  test("saying you need to do something is not doing it, and a model that fails changes nothing", async () => {
    // The task this very entry's suggestion became is not a candidate for the same entry.
    const first = await read("I should email the landlord.", { landlord: { items: [intention("Email the landlord", "I should email the landlord", "need")] } }, { on: YESTERDAY });
    const [suggestion] = await suggestions();
    await db().updateTable("suggestions").set({ status: "accepted", decided_at: new Date() }).where("id", "=", suggestion!.id).execute();
    const task = await db().insertInto("tasks").values({ title: "Email the landlord", suggestion_id: suggestion!.id }).returningAll().executeTakeFirstOrThrow();

    const eager = new RoutedLlm({ done_match: matching({ "": [{ target: `task:${task.id}` }] }) });
    eager.handlers.extraction = extracting({ landlord: { items: [item("accomplishment", "Emailed the landlord", "I should email the landlord", { tense: "past" })] } });
    await ai.with({ llm: eager }, () => process(first.entry, { trigger: "rerun", force: ["extract"] }));
    expect(eager.count("done_match")).toBe(0); // nothing else is open, so the model is not even asked
    expect((await db().selectFrom("tasks").selectAll().executeTakeFirstOrThrow()).status).toBe("open");

    const broken = new RoutedLlm({
      done_match: () => {
        throw new AiError("The model ran out of room before finishing");
      },
    });
    const { entry } = await read("Emailed the landlord at last.", { "at last": { items: [item("accomplishment", "Emailed the landlord", "Emailed the landlord at last", { tense: "past" })] } }, { llm: broken });
    expect(entry.status).toBe("ready");
    expect((await db().selectFrom("tasks").selectAll().executeTakeFirstOrThrow()).status).toBe("open");
    const [run] = await runsOf(entry, "propose");
    expect([run!.status, (run!.output as { evening_match: { reason: string } }).evening_match.reason]).toEqual(["succeeded", "The model ran out of room before finishing"]);
  });
});

describe("the life of what was read", () => {
  const TEXT = "Lunch with Dana. I should email the landlord. I need to book the dentist.";
  const found = {
    Lunch: {
      mentions: [mention("Dana", "person", { name: "Dana" }), mention("the landlord", "person", { relation: "landlord" })],
      items: [intention("Email the landlord", "I should email the landlord", "need"), intention("Book the dentist", "I need to book the dentist", "need")],
    },
  };

  test("a correction supersedes what was read, withdraws what was still waiting, and keeps what you decided", async () => {
    const llm = new RoutedLlm();
    const { entry } = await read(TEXT, found, { llm });
    const [first, second] = await suggestions();
    await db().updateTable("suggestions").set({ status: "accepted", decided_at: new Date() }).where("id", "=", first!.id).execute();
    const oldMoments = (await activeMoments(entry)).map((moment) => moment.id);

    // "Dana" was misheard; and the dentist line goes.
    await correctTranscript(await currentTranscriptOf(await firstAsset(entry)), "Lunch with Dalia. I should email the landlord.");
    llm.handlers.extraction = extracting({
      Lunch: { mentions: [mention("Dalia", "person", { name: "Dalia" }), mention("the landlord", "person", { relation: "landlord" })], items: [intention("Email the landlord", "I should email the landlord", "need")] },
    });
    await ai.with({ llm }, () => process(entry, { trigger: "correction" }));

    // The old moments' mentions and items are kept, inactive.
    expect((await db().selectFrom("mentions").select(["surface", "active"]).where("moment_id", "in", oldMoments).orderBy("id").execute()).map((row) => [row.surface, row.active])).toEqual([
      ["Dana", false],
      ["the landlord", false],
    ]);
    expect(await itemsOf(entry, false)).toHaveLength(2);
    expect((await itemsOf(entry)).map((row) => row.text)).toEqual(["Email the landlord"]);

    // Counts follow: Dana is no longer mentioned anywhere, the landlord still once.
    expect((await entities("person")).map((person) => [person.name, person.mention_count])).toEqual([
      ["Dana", 0],
      ["The landlord", 1],
      ["Dalia", 1],
    ]);

    // What you accepted stands; what was waiting is withdrawn; and the accepted one is not proposed again.
    expect((await suggestions()).map((row) => [row.id, row.title, row.status])).toEqual([
      [first!.id, "Email the landlord", "accepted"],
      [second!.id, "Book the dentist", "withdrawn"],
    ]);
    expect((await runsOf(entry)).slice(-1)[0]).toMatchObject({ pass: "propose", trigger: "correction" });
    expect(TEXT).toBe((await firstAsset(entry)).body); // the raw input never changes
  });

  test("re-running extraction under a new rulebook replaces what the old one read, and both runs stay", async () => {
    const llm = new RoutedLlm();
    const { entry } = await read(TEXT, found, { llm });
    await db().insertInto("rulebooks").values({ pass: "extract", version: 4, instructions: "v4", params: json({}), checksum: "x" }).execute();

    llm.handlers.extraction = extracting({ Lunch: { mentions: [mention("Dana", "person", { name: "Dana" })], items: [intention("Email the landlord", "I should email the landlord", "need")] } });
    await ai.with({ llm }, () => process(entry, { trigger: "rerun", force: ["extract"], versions: { extract: 4 } }));

    expect((await runsOf(entry, "extract")).map((run) => [run.rule_version, run.trigger])).toEqual([["extract@3", "upload"], ["extract@4", "rerun"]]);
    expect((await itemsOf(entry)).map((row) => row.text)).toEqual(["Email the landlord"]);
    expect(await itemsOf(entry, false)).toHaveLength(2);
    expect((await entities("person")).map((person) => [person.name, person.mention_count])).toEqual([["Dana", 1], ["The landlord", 0]]);
    // The dentist is no longer read out of the entry, so its suggestion is withdrawn. The landlord's
    // old suggestion is withdrawn with its item, and proposed afresh from the new one.
    expect((await suggestions()).map((row) => [row.title, row.status])).toEqual([
      ["Email the landlord", "withdrawn"],
      ["Book the dentist", "withdrawn"],
      ["Email the landlord", "pending"],
    ]);
  });

  test("an entry from before phase 2 is read when it is processed again, with or without force", async () => {
    const entry = await process(await textEntry(TEXT, TODAY)); // no model: phase 1 only
    expect(await passes(entry)).toEqual(["normalize:succeeded", "segment:succeeded", "extract:skipped", "connect:embed:skipped"]);
    await process(entry);
    expect(await runsOf(entry, "extract")).toHaveLength(1); // skipped is said once

    const llm = new RoutedLlm({ extraction: extracting(found) });
    await ai.with({ llm }, () => process(entry, { trigger: "rerun", force: ["extract", "resolve", "connect", "propose"] }));
    expect(await passes(entry)).toEqual([
      "normalize:succeeded", "segment:succeeded", "extract:skipped", "connect:embed:skipped",
      "extract:succeeded", "resolve:succeeded", "connect:links:succeeded", "connect:summaries:succeeded", "propose:succeeded",
    ]);
    expect((await suggestions("pending")).map((row) => row.title)).toEqual(["Email the landlord", "Book the dentist"]);

    // Without force the missing work is done just the same.
    const other = await process(await textEntry("Dana rang.", TODAY));
    llm.handlers.extraction = extracting({ rang: { mentions: [mention("Dana", "person", { name: "Dana" })] } });
    await ai.with({ llm }, () => process(other));
    expect((await entity("Dana")).mention_count).toBe(2);
    expect((await runsOf(other, "extract")).map((run) => run.status)).toEqual(["skipped", "succeeded"]);
  });
});

describe("what the pipeline writes is what the inbox, the day and the people screens read", () => {
  test("from an entry to the inbox, to a task, to the day's plan, to an answered question", async () => {
    const owner = await createOwner();
    const api = await client();
    await api.signIn(owner);
    const today = dayIn(owner.user.time_zone);

    await read("Coffee with Dana Levi.", { Coffee: { mentions: [mention("Dana Levi", "person", { name: "Dana Levi" })] } }, { on: addDays(today, -1) });
    const llm = new RoutedLlm({ resolution: deciding({ decision: "unclear" }) });
    const { entry } = await read(
      "This morning I'm going for a run. I should email the landlord. Dana rang.",
      {
        "going for a run": {
          mentions: [mention("Dana", "person", { name: "Dana", quote: "Dana rang." })],
          items: [
            intention("Go for a run", "This morning I'm going for a run", "plan", { when: when({ words: "This morning", day: "today", part_of_day: "morning" }) }),
            intention("Email the landlord", "I should email the landlord", "need"),
          ],
        },
      },
      { on: today, llm },
    );

    // The inbox holds the three things the pipeline proposed, each with the words that triggered it.
    const inbox = (await api.get("/api/suggestions")).json;
    expect(inbox.pending_count).toBe(3);
    const byKind = Object.fromEntries(inbox.suggestions.map((suggestion: { kind: string }) => [suggestion.kind, suggestion]));
    expect(byKind.task).toMatchObject({ title: "Email the landlord", quote: "I should email the landlord", entry_id: entry.id, rule_version: "propose@4" });
    expect(byKind.question).toMatchObject({ title: "Is Dana the same person as Dana Levi?", rule_version: "resolve@1" });

    // The plan you said this morning waits on the day, to confirm in one tap.
    const day = (await api.get(`/api/today?date=${today}`)).json;
    expect(day.plan).toHaveLength(1);
    expect(day.plan[0].entry_id).toBe(entry.id);
    expect(day.plan[0].suggestions.map((suggestion: { title: string }) => suggestion.title)).toEqual(["Go for a run"]);
    const confirmed = await api.post("/api/suggestions/accept", { ids: [byKind.schedule_block.id] });
    expect(confirmed.status).toBe(200);
    expect((await api.get(`/api/today?date=${today}`)).json.schedule.map((item: { title: string; part_of_day: string }) => [item.title, item.part_of_day])).toEqual([["Go for a run", "morning"]]);

    // Accepting the task makes it a task.
    const accepted = (await api.post(`/api/suggestions/${byKind.task.id}/accept`, {})).json;
    expect(accepted.task).toMatchObject({ title: "Email the landlord", status: "open", quote: "I should email the landlord" });

    // Answering the question with the pipeline's own option merges the provisional Dana into Dana Levi.
    const provisional = await entity("Dana");
    const known = await entity("Dana Levi");
    const option = byKind.question.proposal.options[0];
    expect(option).toEqual({ value: `merge:${known.id}`, label: "Yes, the same as Dana Levi" });
    expect((await api.post(`/api/suggestions/${byKind.question.id}/answer`, { value: option.value })).status).toBe(200);
    expect((await entity("Dana")).merged_into_id).toBe(known.id);
    const people = (await api.get("/api/entities?kind=person")).json.entities;
    expect(people.map((person: { name: string; mention_count: number }) => [person.name, person.mention_count])).toEqual([["Dana Levi", 2]]);
    expect(provisional.id).not.toBe(known.id);

    // And the entry itself shows what was found in its moment.
    const shown = (await api.entry(entry.id)).inputs[0]!.moments![0]!;
    expect(shown.mentions!.map((found) => [found.entity.name, found.surface])).toEqual([["Dana Levi", "Dana"]]);
    expect(shown.items!.map((found) => [found.kind, found.text])).toEqual([["intention", "Go for a run"], ["intention", "Email the landlord"]]);
  });
});

describe("one job per pass, and failures that stay where they are", () => {
  const TEXT = "Dana and I should email the landlord.";
  const found = { landlord: { mentions: [mention("Dana", "person", { name: "Dana" })], items: [intention("Email the landlord", "should email the landlord", "need")] } };

  test("a failed extraction leaves the entry ready and says what failed; nothing later runs on nothing", async () => {
    const llm = new RoutedLlm({
      extraction: () => {
        throw new AiError("The model returned something that is not valid JSON");
      },
    });
    const entry = await ai.with({ llm }, async () => process(await textEntry(TEXT, TODAY)));

    expect([entry.status, entry.status_detail]).toEqual(["ready", null]);
    expect(await passes(entry)).toEqual(["normalize:succeeded", "segment:succeeded", "extract:failed", "connect:embed:skipped"]);
    expect((await runsOf(entry, "extract"))[0]!.error).toBe("AiError: The model returned something that is not valid JSON");
    expect(queue.ran).toEqual([QUEUES.normalize, QUEUES.segment, QUEUES.extract, QUEUES.resolve, QUEUES.connect, QUEUES.propose]);

    // It can simply be run again.
    llm.handlers.extraction = extracting(found);
    await ai.with({ llm }, () => process(entry));
    expect((await entity("Dana")).mention_count).toBe(1);
    expect(await suggestions("pending")).toHaveLength(1);
  });

  test("a bug in a later pass does not take the entry with it", async () => {
    const llm = new RoutedLlm({
      extraction: () => {
        throw new TypeError("Cannot read properties of undefined");
      },
    });
    const entry = await ai.with({ llm }, async () => process(await textEntry(TEXT, TODAY)));
    expect(entry.status).toBe("ready");
    expect((await runsOf(entry, "extract"))[0]!.status).toBe("failed");
  });

  test("a provider outage in a later pass is retried on its own, and gives up without failing the entry", async () => {
    let down = true;
    const llm = new RoutedLlm({
      extraction: (input) => {
        if (down) throw new TransientError("Model is unavailable right now");
        return extracting(found)(input);
      },
    });
    const entry = await textEntry(TEXT, TODAY);

    await ai.with({ llm }, async () => {
      await enqueueProcessing(entry.id);
      await queue.drain();
      // Extraction is waiting on its retry; the passes before it are finished and are not run again.
      expect(queue.ran).toEqual([QUEUES.normalize, QUEUES.segment, QUEUES.extract]);
      expect(queue.retrying.map((job) => job.name)).toEqual([QUEUES.extract]);
      expect((await reload(entry)).status).toBe("processing");

      down = false;
      await queue.drain({ retry: true });
    });
    expect(queue.ran).toEqual([QUEUES.normalize, QUEUES.segment, QUEUES.extract, QUEUES.extract, QUEUES.resolve, QUEUES.connect, QUEUES.propose]);
    expect((await reload(entry)).status).toBe("ready");
    expect((await runsOf(entry, "extract")).map((run) => run.status)).toEqual(["failed", "succeeded"]);
    expect(await suggestions("pending")).toHaveLength(1);

    // An outage that outlasts every retry: the entry is still ready, with what was captured.
    const other = await textEntry("Another entry, and the model stays down.", TODAY);
    down = true;
    await ai.with({ llm }, async () => {
      await enqueueProcessing(other.id);
      await queue.drain({ retry: true });
    });
    expect(await runsOf(other, "extract")).toHaveLength(RETRY_LIMIT + 1);
    expect([(await reload(other)).status, (await activeMoments(other)).length]).toEqual(["ready", 1]);
  });

  test("an embedding outage that outlasts every retry leaves the entry ready", async () => {
    const entry = await textEntry(TEXT, TODAY);

    await ai.with({ embedding: new Unavailable() }, async () => {
      await enqueueProcessing(entry.id);
      await queue.drain();
      // Embedding is waiting on its retry; the entry is not failed while it does.
      expect(queue.retrying.map((job) => job.name)).toEqual([QUEUES.connect]);
      expect((await reload(entry)).status).toBe("processing");

      await queue.drain({ retry: true });
    });

    const after = await reload(entry);
    expect([after.status, after.status_detail]).toEqual(["ready", null]);
    const connects = await runsOf(entry, "connect");
    expect(connects).toHaveLength(RETRY_LIMIT + 1);
    expect(connects.every((run) => run.status === "failed" && run.error === "TransientError: Model is unavailable right now")).toBe(true);
    // The chain went on to its end after the last attempt, once.
    expect(queue.ran.filter((name) => name === QUEUES.propose)).toHaveLength(1);
    expect((await activeMoments(entry)).length).toBe(1);

    // When the model is back, running the entry again fills in what was missed.
    await ai.with({ embedding: new FakeEmbedding() }, () => process(entry));
    expect((await activeMoments(entry))[0]!.embedding_model).toBe("fake-embedding");
  });

  test("forcing propose withdraws what was waiting from the entry and proposes afresh", async () => {
    const llm = new RoutedLlm();
    const { entry } = await read(TEXT, found, { llm });
    await ai.with({ llm }, () => process(entry, { trigger: "rerun", force: ["propose"] }));

    expect((await suggestions()).map((row) => [row.title, row.status])).toEqual([
      ["Email the landlord", "withdrawn"],
      ["Email the landlord", "pending"],
    ]);
    expect((await runsOf(entry, "propose")).map((run) => run.trigger)).toEqual(["upload", "rerun"]);
  });
});

describe("putting an entry's date right", () => {
  test("re-reads the dates in it: what was waiting is proposed again for the new day, once, and what you decided stands", async () => {
    const owner = await createOwner();
    const api = await client();
    await api.signIn(owner);
    const found = {
      landlord: {
        items: [
          intention("Email the landlord", "I need to email the landlord tomorrow", "need", { when: when({ words: "tomorrow", day: "tomorrow" }) }),
          intention("Fix the bike", "I should fix the bike tomorrow", "need", { when: when({ words: "tomorrow", day: "tomorrow" }) }),
        ],
      },
    };
    const { entry, llm } = await read("I need to email the landlord tomorrow. I should fix the bike tomorrow.", found);
    const first = await suggestions();
    expect(first.map((row) => [row.title, (row.proposal as { due_on: string }).due_on])).toEqual([
      ["Email the landlord", TOMORROW],
      ["Fix the bike", TOMORROW],
    ]);
    expect((await api.post(`/api/suggestions/${first[1]!.id}/accept`, {})).status).toBe(200); // you took the bike task as it was

    // The page was written two days ago, not on the day it was uploaded.
    const written = addDays(TODAY, -2);
    const changeDate = () =>
      ai.with({ llm }, async () => {
        const response = await api.patch(`/api/entries/${entry.id}`, { occurred_on: written });
        await performJobs();
        return response;
      });
    expect((await changeDate()).status).toBe(200);
    expect((await runsOf(entry)).filter((run) => run.trigger === "correction").map((run) => run.pass)).toEqual(expect.arrayContaining(["extract", "propose"]));

    expect((await suggestions()).map((row) => [row.title, row.status, (row.proposal as { due_on: string }).due_on])).toEqual([
      ["Email the landlord", "withdrawn", TOMORROW],
      ["Fix the bike", "accepted", TOMORROW], // decided: left alone, and not proposed again
      ["Email the landlord", "pending", YESTERDAY], // counted from the day the entry is about
    ]);

    // The same date again changes nothing and runs nothing.
    const runs = (await runsOf(entry)).length;
    await changeDate();
    expect((await runsOf(entry)).length).toBe(runs);
    expect(await suggestions("pending")).toHaveLength(1);
  });

  test("an entry saved with no date is filed under the owner's own day, not the UTC one", async () => {
    // A zone whose calendar day differs from UTC's right now.
    const zone = dayIn("Pacific/Kiritimati") !== dayIn("UTC") ? "Pacific/Kiritimati" : "Pacific/Pago_Pago";
    expect(dayIn(zone)).not.toBe(dayIn("UTC"));
    const owner = await createOwner();
    await db().updateTable("users").set({ time_zone: zone }).where("id", "=", owner.user.id).execute();
    const api = await client();
    await api.signIn(owner);
    const created = await api.post("/api/entries", { inputs: [{ text: "Just a line." }] });
    expect(created.status).toBe(201);
    expect(created.json.entry.occurred_on).toBe(dayIn(zone));
  });
});
