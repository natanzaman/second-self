import { describe, expect, test } from "vitest";
import { EXTRACTION_SCHEMA_WITH_BEFORE, EXTRACTION_SCHEMA_WITH_RECURRENCE } from "../src/ai/extraction-schemas";
import { ai } from "../src/ai";
import { db, json } from "../src/db";
import type { EntryRow } from "../src/db/schema";
import { addDays, dayIn } from "../src/domain/when";
import { recurrenceOf } from "../src/pipeline/extract";
import { RoutedLlm, extracting, intention, when, type Found } from "./support/fake-extraction";
import { Client, client, createOwner, process, runsOf, textEntry } from "./support/helpers";
import { passage, reloadSuggestion, suggestion } from "./support/phase2";

// Tracks, piece 3: an entry that says you want to do something regularly, or
// stop doing something, offers to start a track in the inbox. extract@3 reads
// how often; propose@3 makes the offer; accepting it makes the track.

const TODAY = dayIn("UTC");

/** How often, as the model returns it under extract@3. */
const often = (values: Record<string, unknown> = {}) => ({ pattern: "none", weekdays: [], times_per_week: 0, stop: false, title: "", ...values });

const suggestions = (status?: string) => {
  let scope = db().selectFrom("suggestions").selectAll();
  if (status) scope = scope.where("status", "=", status);
  return scope.orderBy("id").execute();
};
const itemsOf = (entry: Pick<EntryRow, "id">) => db().selectFrom("extracted_items").selectAll().where("entry_id", "=", entry.id).where("active", "=", true).orderBy("id").execute();
const skippedOf = async (entry: Pick<EntryRow, "id">) => ((await runsOf(entry, "propose")).at(-1)!.output as { skipped: { text: string; reason: string }[] }).skipped.map((row) => [row.text, row.reason]);

async function read(body: string, found: Record<string, Found>, options: { on?: string; versions?: { extract?: number; propose?: number } } = {}) {
  const llm = new RoutedLlm({ extraction: extracting(found) });
  const entry = await ai.with({ llm }, async () => process(await textEntry(body, options.on ?? TODAY), { versions: options.versions ?? {} }));
  return { entry, llm };
}

const HABITS = "I really want to start reading every night before bed, even just ten pages. I'll go to the gym on Mondays and Thursdays. I need to swim three times a week. I need to stop scrolling after midnight.";
const habits: Record<string, Found> = {
  "reading every night": {
    items: [
      intention("Read ten pages every night before bed", "I really want to start reading every night before bed, even just ten pages", "wish", {
        strength: "strong",
        when: when({ words: "every night before bed", part_of_day: "night" }),
        recurrence: often({ pattern: "daily", title: "Read 10 pages" }),
      }),
      intention("Go to the gym on Mondays and Thursdays", "I'll go to the gym on Mondays and Thursdays", "plan", {
        recurrence: often({ pattern: "weekly_days", weekdays: ["thursday", "monday"], title: "Go to the gym" }),
      }),
      intention("Swim three times a week", "I need to swim three times a week", "need", { recurrence: often({ pattern: "times_per_week", times_per_week: 3, title: "Swim" }) }),
      intention("Stop scrolling after midnight", "I need to stop scrolling after midnight", "need", { recurrence: often({ stop: true, title: "Scrolling after midnight" }) }),
    ],
  },
};

describe("extract@3: how often an intention is meant", () => {
  test("is the current rulebook, asks in v2's shape with recurrence added to each item, and keeps it on intentions", async () => {
    const { entry, llm } = await read(HABITS, habits);
    const call = llm.calls.find((made) => made.name === "extraction")!;
    const rulebook = await db().selectFrom("rulebooks").selectAll().where("pass", "=", "extract").where("active", "=", true).executeTakeFirstOrThrow();
    expect(rulebook.version).toBe(3);
    expect(call.instructions).toBe(rulebook.instructions);
    expect(call.instructions).toMatch(/most days/);

    // v2's schema, exactly, with one more required field on each item.
    const v3 = JSON.parse(JSON.stringify(EXTRACTION_SCHEMA_WITH_RECURRENCE));
    expect(JSON.parse(JSON.stringify(call.schema))).toEqual(v3);
    const items = v3.properties.extractions.items.properties.items.items;
    expect(items.required.at(-1)).toBe("recurrence");
    expect(items.properties.recurrence.required).toEqual(["pattern", "weekdays", "times_per_week", "stop", "title"]);
    delete items.properties.recurrence;
    items.required.pop();
    expect(v3).toEqual(JSON.parse(JSON.stringify(EXTRACTION_SCHEMA_WITH_BEFORE)));

    expect((await runsOf(entry, "extract"))[0]!.rule_version).toBe("extract@3");
    expect((await itemsOf(entry)).map((row) => row.details.recurrence)).toEqual([
      { pattern: "daily", days_of_week: null, times_per_week: null, stop: false, title: "Read 10 pages" },
      { pattern: "weekly_days", days_of_week: [1, 4], times_per_week: null, stop: false, title: "Go to the gym" },
      { pattern: "times_per_week", days_of_week: null, times_per_week: 3, stop: false, title: "Swim" },
      { pattern: "none", days_of_week: null, times_per_week: null, stop: true, title: "Scrolling after midnight" },
    ]);
  });

  test("under extract@2 the model is asked in v2's shape and nothing about recurrence is kept", async () => {
    const { entry, llm } = await read(HABITS, habits, { versions: { extract: 2, propose: 2 } });
    const call = llm.calls.find((made) => made.name === "extraction")!;
    expect(JSON.parse(JSON.stringify(call.schema))).toEqual(JSON.parse(JSON.stringify(EXTRACTION_SCHEMA_WITH_BEFORE)));
    expect((await runsOf(entry, "extract"))[0]!.rule_version).toBe("extract@2");
    for (const row of await itemsOf(entry)) expect(row.details).not.toHaveProperty("recurrence");
  });

  test("a recurrence that does not hold together is none", () => {
    expect(recurrenceOf(often({ pattern: "weekly_days", weekdays: ["sunday", "monday", "monday", "someday"] }))).toMatchObject({ pattern: "weekly_days", days_of_week: [1, 7] });
    expect(recurrenceOf(often({ pattern: "weekly_days", weekdays: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] }))).toMatchObject({ pattern: "daily", days_of_week: null });
    expect(recurrenceOf(often({ pattern: "weekly_days", weekdays: [] })).pattern).toBe("none");
    expect(recurrenceOf(often({ pattern: "times_per_week", times_per_week: 0 })).pattern).toBe("none");
    expect(recurrenceOf(often({ pattern: "times_per_week", times_per_week: 9 })).pattern).toBe("none");
    expect(recurrenceOf(often({ pattern: "times_per_week", times_per_week: 2.5 })).pattern).toBe("none");
    expect(recurrenceOf(often({ pattern: "often", title: "Run" }))).toEqual({ pattern: "none", days_of_week: null, times_per_week: null, stop: false, title: "" });
    expect(recurrenceOf(undefined)).toEqual({ pattern: "none", days_of_week: null, times_per_week: null, stop: false, title: "" });
    expect(recurrenceOf(often({ stop: true, title: "Coffee after 2" }))).toEqual({ pattern: "none", days_of_week: null, times_per_week: null, stop: true, title: "Coffee after 2" });
  });
});

describe("propose@3: an offer to start a track", () => {
  test("every day, set days, a count a week and a stop become track offers, and not tasks", async () => {
    const { entry } = await read(HABITS, habits);
    const made = await suggestions("pending");
    expect(made.map((row) => [row.kind, row.title, row.proposal])).toEqual([
      // "Every night" is the evening, nudged at the evening's hour from part_of_day_times.
      ["track", "Read 10 pages", { title: "Read 10 pages", track_kind: "daily", days_of_week: null, times_per_week: null, nudge_time: "18:00", group_id: null, started_on: TODAY }],
      ["track", "Go to the gym", { title: "Go to the gym", track_kind: "weekly", days_of_week: [1, 4], times_per_week: null, nudge_time: null, group_id: null, started_on: TODAY }],
      ["track", "Swim", { title: "Swim", track_kind: "weekly", days_of_week: null, times_per_week: 3, nudge_time: null, group_id: null, started_on: TODAY }],
      ["track", "Scrolling after midnight", { title: "Scrolling after midnight", track_kind: "avoid", days_of_week: null, times_per_week: null, nudge_time: null, group_id: null, started_on: TODAY }],
    ]);
    for (const row of made) {
      expect([row.rule_version, row.entry_id, row.extracted_item_id !== null]).toEqual(["propose@3", entry.id, true]);
      expect(HABITS).toContain(row.quote);
    }
    expect(await db().selectFrom("tracks").selectAll().execute()).toEqual([]); // nothing is made until you accept it

    const [run] = await runsOf(entry, "propose");
    const output = run!.output as { proposed: { kind: string }[]; skipped: unknown[] };
    expect([run!.status, run!.rule_version, output.proposed.map((row) => row.kind), output.skipped]).toEqual(["succeeded", "propose@3", ["track", "track", "track", "track"], []]);
  });

  test("a clock time said becomes the nudge; the entry's own day is the start; an old entry offers nothing", async () => {
    const found = {
      "at 7": { items: [intention("Run every morning at 7", "I'll run every morning at 7", "plan", { when: when({ words: "every morning at 7", time: "07:00" }), recurrence: often({ pattern: "daily", title: "Run" }) })] },
    };
    const written = addDays(TODAY, -3);
    await read("I'll run every morning at 7.", found, { on: written });
    expect((await suggestions("pending")).map((row) => row.proposal)).toEqual([
      { title: "Run", track_kind: "daily", days_of_week: null, times_per_week: null, nudge_time: "07:00", group_id: null, started_on: written },
    ]);

    const old = await read("I'll run every morning at 7, long ago.", found, { on: addDays(TODAY, -30) });
    expect(await suggestions()).toHaveLength(1);
    expect(await skippedOf(old.entry)).toEqual([["Run every morning at 7", "the entry is more than 14 days old"]]);
  });

  test("a title is made from the action when the model gave none", async () => {
    await read("I'll stretch every morning. No more coffee after 2.", {
      stretch: {
        items: [
          intention("Stretch every morning", "I'll stretch every morning", "plan", { recurrence: often({ pattern: "daily" }) }),
          intention("Stop drinking coffee after 2", "No more coffee after 2", "need", { recurrence: often({ stop: true }) }),
        ],
      },
    });
    expect((await suggestions("pending")).map((row) => [row.title, (row.proposal as { track_kind: string }).track_kind])).toEqual([
      ["Stretch", "daily"],
      ["Drinking coffee after 2", "avoid"],
    ]);
  });

  test("weak wishes, 'most days', one-off plans and reminder requests are handled as before", async () => {
    const text = "Maybe I'd like to meditate every day. I should run most days. Tomorrow I'll go for a walk. I'd love to learn the piano. Remind me every day to take my vitamins.";
    const { entry } = await read(text, {
      meditate: {
        items: [
          intention("Meditate every day", "Maybe I'd like to meditate every day", "wish", { strength: "weak", recurrence: often({ pattern: "daily", title: "Meditate" }) }),
          intention("Run most days", "I should run most days", "need", { recurrence: often() }),
          intention("Go for a walk", "Tomorrow I'll go for a walk", "plan", { when: when({ words: "Tomorrow", day: "tomorrow" }), recurrence: often() }),
          intention("Learn the piano", "I'd love to learn the piano", "wish", { recurrence: often() }),
          intention("Take my vitamins", "Remind me every day to take my vitamins", "reminder_request", { recurrence: often({ pattern: "daily", title: "Take my vitamins" }) }),
        ],
      },
    });
    expect((await suggestions("pending")).map((row) => [row.kind, row.title])).toEqual([
      ["task", "Run most days"],
      ["schedule_block", "Go for a walk"],
      ["task", "Take my vitamins"],
    ]);
    expect(await skippedOf(entry)).toEqual([
      ["Meditate every day", "said in passing"],
      ["Learn the piano", "a wish: counted toward a goal, not a task"],
    ]);
  });

  test("propose@2 gives exactly its old output for the same intentions", async () => {
    const { entry } = await read(HABITS, habits, { versions: { propose: 2 } });
    expect((await suggestions("pending")).map((row) => [row.kind, row.title, row.proposal, row.rule_version])).toEqual([
      ["task", "Go to the gym on Mondays and Thursdays", { title: "Go to the gym on Mondays and Thursdays", due_on: null, notes: null }, "propose@2"],
      ["task", "Swim three times a week", { title: "Swim three times a week", due_on: null, notes: null }, "propose@2"],
      ["task", "Stop scrolling after midnight", { title: "Stop scrolling after midnight", due_on: null, notes: null }, "propose@2"],
    ]);
    expect(await skippedOf(entry)).toEqual([["Read ten pages every night before bed", "a wish: counted toward a goal, not a task"]]);
    expect((await runsOf(entry, "propose"))[0]!.rule_version).toBe("propose@2");
  });

  test("a wish offered as a track is not counted toward a goal from the same entry", async () => {
    const wish = (words: string, recurrence = often()) => ({ [words]: { items: [intention("Learn to sail", words, "wish", { first_step: "Find a course", recurrence })] } });
    await read("I want to learn to sail.", wish("I want to learn to sail"), { on: addDays(TODAY, -20) });
    await read("I'd love to learn to sail.", wish("I'd love to learn to sail"), { on: addDays(TODAY, -9) });
    await read("I want to sail every Saturday.", wish("I want to sail every Saturday", often({ pattern: "weekly_days", weekdays: ["saturday"], title: "Sail" })));
    expect((await suggestions()).map((row) => [row.kind, row.title])).toEqual([["track", "Sail"]]);
  });

  test("no offer when a track alike is active or paused, or the offer is waiting or was decided lately", async () => {
    const said = (words: string, title: string) => ({ [words]: { items: [intention(title, words, "need", { recurrence: often({ pattern: "daily", title }) })] } });

    await db().insertInto("tracks").values({ kind: "daily", title: "Read 10 pages", started_on: TODAY }).execute();
    const active = await read("I need to read ten pages every day.", said("I need to read ten pages every day", "Read 10 pages"));
    expect(await skippedOf(active.entry)).toEqual([["Read 10 pages", "already an active track"]]);
    await db().updateTable("tracks").set({ status: "paused" }).execute();
    const paused = await read("I need to read 10 pages a day.", said("I need to read 10 pages a day", "Read 10 pages"));
    expect(await skippedOf(paused.entry)).toEqual([["Read 10 pages", "already a paused track"]]);

    // An archived track is no longer kept, so the offer is made again.
    await db().updateTable("tracks").set({ status: "archived" }).execute();
    await read("I need to read 10 pages daily.", said("I need to read 10 pages daily", "Read 10 pages"));
    expect((await suggestions("pending")).map((row) => [row.kind, row.title])).toEqual([["track", "Read 10 pages"]]);

    const waiting = await read("Really, read 10 pages every day.", said("read 10 pages every day", "Read 10 pages a day"));
    expect(await skippedOf(waiting.entry)).toEqual([["Read 10 pages a day", "already waiting in the inbox"]]);

    await db().updateTable("suggestions").set({ status: "dismissed", decided_at: new Date() }).execute();
    const dismissed = await read("Read 10 pages every day, I said.", said("Read 10 pages every day", "Read 10 pages"));
    expect(await skippedOf(dismissed.entry)).toEqual([["Read 10 pages", "already dismissed before"]]);

    // Decided longer ago than duplicate_window_days: it may be offered again.
    await db().updateTable("suggestions").set({ decided_at: new Date(Date.now() - 31 * 86_400_000) }).execute();
    await read("Every day I need to read 10 pages.", said("Every day I need to read 10 pages", "Read 10 pages"));
    expect((await suggestions("pending")).map((row) => row.title)).toEqual(["Read 10 pages"]);

    // Two alike in one entry are offered once; a task of the same name is not a reason to skip a track.
    await db().updateTable("suggestions").set({ status: "dismissed", decided_at: new Date(Date.now() - 40 * 86_400_000) }).execute();
    await db().insertInto("tasks").values({ title: "Floss" }).execute();
    const twice = await read("I need to floss every day. Floss daily!", {
      "floss every day": { items: [intention("Floss", "I need to floss every day", "need", { recurrence: often({ pattern: "daily", title: "Floss" }) }), intention("Floss", "Floss daily", "need", { recurrence: often({ pattern: "daily", title: "Floss" }) })] },
    });
    expect((await suggestions("pending")).map((row) => row.title)).toEqual(["Floss"]);
    expect(await skippedOf(twice.entry)).toEqual([["Floss", "already proposed from this entry"]]);
  });

  test("a forced re-run withdraws a waiting offer and makes it afresh", async () => {
    const { entry } = await read(HABITS, habits);
    const llm = new RoutedLlm({ extraction: extracting(habits) });
    await ai.with({ llm }, () => process(entry, { trigger: "rerun", force: ["propose"] }));
    const rows = await suggestions();
    expect(rows.filter((row) => row.status === "withdrawn")).toHaveLength(4);
    expect(rows.filter((row) => row.status === "pending").map((row) => row.kind)).toEqual(["track", "track", "track", "track"]);
  });
});

describe("accepting a track offer", () => {
  let api: Client;
  const offer = (title: string, proposal: Record<string, unknown>, at?: Awaited<ReturnType<typeof passage>>) =>
    suggestion("track", title, { at, ruleVersion: "propose@3", proposal: { track_kind: "daily", days_of_week: null, times_per_week: null, nudge_time: null, group_id: null, started_on: "2026-11-20", ...proposal } });

  const setUp = async () => {
    api = await client();
    await api.signIn(await createOwner());
  };

  test("makes the track as POST /api/tracks would, linked to the offer; undo archives it and accepting again brings it back as it was", async () => {
    await setUp();
    const at = await passage("I really want to start reading every night before bed, even just ten pages.", "2026-11-20");
    const row = await offer("Read 10 pages", { nudge_time: "22:00" }, at);

    const accepted = await api.post(`/api/suggestions/${row.id}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.json.track).toMatchObject({ kind: "daily", title: "Read 10 pages", status: "active", started_on: "2026-11-20", nudge_time: "22:00", group_id: null, suggestion_id: row.id, core_memory_id: null });
    expect(accepted.json.suggestion).toMatchObject({ status: "accepted", edited: false, decision: null, result: { track_id: accepted.json.track.id } });
    expect(accepted.json.task).toBeUndefined();
    expect((await api.get("/api/tracks")).json.tracks.map((track: { title: string }) => track.title)).toEqual(["Read 10 pages"]);

    // Marked, then undone: the track is put aside with its days, never deleted.
    const today = dayIn("UTC");
    await api.request("PUT", `/api/tracks/${accepted.json.track.id}/days/${today}`, { body: { state: "kept" } });
    const reopened = await api.post(`/api/suggestions/${row.id}/reopen`);
    // Waiting again, it names the track it made, which accepting brings back.
    expect(reopened.json.suggestion).toMatchObject({ status: "pending", result: { track_id: accepted.json.track.id } });
    const archived = await db().selectFrom("tracks").selectAll().executeTakeFirstOrThrow();
    expect([archived.status, archived.status_before_undo]).toEqual(["archived", "active"]);
    expect((await api.get("/api/tracks")).json.tracks).toEqual([]);

    // Accepted again: the same track, as it was, its marked day included.
    const again = await api.post(`/api/suggestions/${row.id}/accept`);
    expect(again.json.track).toMatchObject({ id: accepted.json.track.id, status: "active", title: "Read 10 pages", nudge_time: "22:00" });
    expect(again.json.track.stats.today_state).toBe("kept");
    expect(again.json.suggestion.result).toEqual({ track_id: accepted.json.track.id });
    expect(await db().selectFrom("tracks").select("id").execute()).toHaveLength(1);

    // A status the owner gave it before the undo comes back; archived by the owner stays archived.
    await api.patch(`/api/tracks/${accepted.json.track.id}`, { status: "paused" });
    await api.post(`/api/suggestions/${row.id}/reopen`);
    expect((await api.post(`/api/suggestions/${row.id}/accept`)).json.track.status).toBe("paused");
    await api.patch(`/api/tracks/${accepted.json.track.id}`, { status: "archived" });
    await api.post(`/api/suggestions/${row.id}/reopen`);
    expect((await api.post(`/api/suggestions/${row.id}/accept`)).json.track.status).toBe("archived");

    expect((await api.post(`/api/suggestions/${row.id}/accept`)).status).toBe(409);
  });

  test("an edit changes the shape, days, group and nudge, and only the real changes are kept", async () => {
    await setUp();
    const group = (await api.post("/api/track-groups", { name: "Mind" })).json.group;
    const row = await offer("Read 10 pages", {});

    const accepted = await api.post(`/api/suggestions/${row.id}/accept`, {
      changes: { title: "Read 10 pages", track_kind: "weekly", days_of_week: [4, 1], times_per_week: null, group_id: group.id, nudge_time: "21:30" },
    });
    expect(accepted.status).toBe(200);
    expect(accepted.json.track).toMatchObject({ kind: "weekly", days_of_week: [1, 4], times_per_week: null, group_id: group.id, nudge_time: "21:30", title: "Read 10 pages" });
    expect(accepted.json.suggestion).toMatchObject({ edited: true, decision: { track_kind: "weekly", days_of_week: [4, 1], group_id: group.id, nudge_time: "21:30" } });

    // To a count a week, and to a stop.
    const swim = await offer("Swim", { track_kind: "weekly", days_of_week: [1, 3] });
    const counted = await api.post(`/api/suggestions/${swim.id}/accept`, { changes: { track_kind: "weekly", days_of_week: null, times_per_week: 2 } });
    expect(counted.json.track).toMatchObject({ kind: "weekly", days_of_week: null, times_per_week: 2 });
    const coffee = await offer("Coffee after 2", {});
    const stop = await api.post(`/api/suggestions/${coffee.id}/accept`, { changes: { track_kind: "avoid", nudge_time: null } });
    expect(stop.json.track).toMatchObject({ kind: "avoid", title: "Coffee after 2", nudge_time: null });
  });

  test("dismissing makes nothing", async () => {
    await setUp();
    const row = await offer("Scrolling after midnight", { track_kind: "avoid" });
    const dismissed = await api.post(`/api/suggestions/${row.id}/dismiss`);
    expect(dismissed.json.suggestion).toMatchObject({ status: "dismissed", result: null });
    expect(dismissed.json.track).toBeUndefined();
    expect(await db().selectFrom("tracks").selectAll().execute()).toEqual([]);
    // Undoing a dismissal makes nothing either.
    await api.post(`/api/suggestions/${row.id}/reopen`);
    expect(await db().selectFrom("tracks").selectAll().execute()).toEqual([]);
  });

  test("a change that does not fit the track rules is refused in a sentence, and nothing is made", async () => {
    await setUp();
    const row = await offer("Read 10 pages", {});
    const refused = async (changes: Record<string, unknown>, message: string) => {
      const response = await api.post(`/api/suggestions/${row.id}/accept`, { changes });
      expect([response.status, response.json.message]).toEqual([422, message]);
    };
    await refused({ track_kind: "goal" }, "Choose every day, certain days or stop doing.");
    await refused({ track_kind: "weekly", days_of_week: null, times_per_week: null }, "A weekly track has either days of the week or a number of times a week, one of the two.");
    await refused({ track_kind: "weekly", days_of_week: [1, 2], times_per_week: 2 }, "A weekly track has either days of the week or a number of times a week, one of the two.");
    await refused({ track_kind: "weekly", days_of_week: [1, 1] }, "Days of the week are 1 (Monday) to 7 (Sunday), each once, at least one.");
    await refused({ days_of_week: [8] }, "Days of the week are 1 (Monday) to 7 (Sunday), each once, at least one.");
    await refused({ times_per_week: 9 }, "Times a week is a whole number from 1 to 7.");
    await refused({ track_kind: "daily", days_of_week: [1] }, "A daily track has no days of the week.");
    // A change that leaves the rest of the proposal not fitting is caught on the whole result.
    await refused({ days_of_week: [1] }, "A daily track has no days of the week.");
    await refused({ group_id: 999 }, "That group does not exist.");
    await refused({ nudge_time: "25:00" }, "Write times like 09:30.");
    await refused({ title: "" }, "Give it a title.");
    await refused({ title: "   " }, "Give it a title.");
    await refused({ started_on: "1999-12-31" }, "Start on 1 January 2000 or later.");
    expect(await db().selectFrom("tracks").selectAll().execute()).toEqual([]);
    expect((await reloadSuggestion(row.id)).status).toBe("pending");

    // An offer whose stored shape is broken is refused too, not half made.
    const broken = await suggestion("track", "Broken", { proposal: { track_kind: undefined } as never });
    await db().updateTable("suggestions").set({ proposal: json({ title: "Broken" }) }).where("id", "=", broken.id).execute();
    const response = await api.post(`/api/suggestions/${broken.id}/accept`);
    expect([response.status, response.json.message]).toEqual([422, "Choose every day, certain days or stop doing."]);
  });
});

describe("review fixes", () => {
  let api: Client;
  const setUp = async () => {
    api = await client();
    await api.signIn(await createOwner());
  };
  const offer = (title: string, proposal: Record<string, unknown>, at?: Awaited<ReturnType<typeof passage>>) =>
    suggestion("track", title, { at, ruleVersion: "propose@3", proposal: { track_kind: "daily", days_of_week: null, times_per_week: null, nudge_time: null, group_id: null, started_on: "2026-11-20", ...proposal } });

  test("1. accepted again after an undo, a new title, group and nudge are applied; a new shape is refused; the decision is what stands", async () => {
    await setUp();
    const group = (await api.post("/api/track-groups", { name: "Mind" })).json.group;
    const row = await offer("Read 10 pages", { nudge_time: "22:00" });
    const first = await api.post(`/api/suggestions/${row.id}/accept`, { changes: { track_kind: "weekly", days_of_week: [1, 4] } });
    await api.post(`/api/suggestions/${row.id}/reopen`);

    // Pending again, the offer says which track accepting will bring back.
    const listed = (await api.get("/api/suggestions")).json.suggestions.find((one: { id: number }) => one.id === row.id);
    expect(listed.result).toEqual({ track_id: first.json.track.id });

    const shape = await api.post(`/api/suggestions/${row.id}/accept`, { changes: { track_kind: "daily", days_of_week: null } });
    expect([shape.status, shape.json.message]).toEqual([422, "A track's shape is set when it is made. Change it on the track's page, or make a new track."]);
    const days = await api.post(`/api/suggestions/${row.id}/accept`, { changes: { track_kind: "weekly", days_of_week: [2] } });
    expect(days.status).toBe(422);
    expect((await reloadSuggestion(row.id)).status).toBe("pending");

    // The track's own shape sent back is no change; title, group and nudge are applied.
    const again = await api.post(`/api/suggestions/${row.id}/accept`, {
      changes: { title: "Read before bed", track_kind: "weekly", days_of_week: [1, 4], times_per_week: null, group_id: group.id, nudge_time: "21:00" },
    });
    expect(again.status).toBe(200);
    expect(again.json.track).toMatchObject({ id: first.json.track.id, title: "Read before bed", kind: "weekly", days_of_week: [1, 4], group_id: group.id, nudge_time: "21:00", status: "active" });
    expect(again.json.suggestion).toMatchObject({
      edited: true,
      decision: { title: "Read before bed", track_kind: "weekly", days_of_week: [1, 4], group_id: group.id, nudge_time: "21:00" },
    });

    // Undone and accepted again with nothing changed: the decision says what the track is, not nothing.
    await api.post(`/api/suggestions/${row.id}/reopen`);
    const plain = await api.post(`/api/suggestions/${row.id}/accept`);
    expect(plain.json.suggestion).toMatchObject({ edited: true, decision: { title: "Read before bed", nudge_time: "21:00" } });

    // A group that does not exist is refused as PATCH refuses it.
    await api.post(`/api/suggestions/${row.id}/reopen`);
    const bad = await api.post(`/api/suggestions/${row.id}/accept`, { changes: { group_id: 999 } });
    expect([bad.status, bad.json.message]).toEqual([422, "That group does not exist."]);
  });

  test("2. a one-off day cancels a stop, not a habit: 'stop by the bank tomorrow' stays a task; 'every day starting tomorrow' starts tomorrow", async () => {
    const tomorrow = addDays(TODAY, 1);
    await read("Tomorrow I need to stop by the bank. I'll run every day starting tomorrow. I'll go to the gym every Monday. From yesterday on I floss every day.", {
      bank: {
        items: [
          intention("Stop by the bank", "Tomorrow I need to stop by the bank", "need", { when: when({ words: "Tomorrow", day: "tomorrow" }), recurrence: often({ stop: true, title: "The bank" }) }),
          intention("Run", "I'll run every day starting tomorrow", "plan", { when: when({ words: "tomorrow", day: "tomorrow" }), recurrence: often({ pattern: "daily", title: "Run" }) }),
          intention("Go to the gym", "I'll go to the gym every Monday", "plan", { when: when({ words: "every Monday", day: "monday" }), recurrence: often({ pattern: "weekly_days", weekdays: ["monday"], title: "Go to the gym" }) }),
          intention("Floss", "From yesterday on I floss every day", "plan", { when: when({ words: "From yesterday", day: "yesterday" }), recurrence: often({ pattern: "daily", title: "Floss" }) }),
        ],
      },
    });
    const rows = await suggestions("pending");
    expect(rows.map((row) => [row.kind, row.title])).toEqual([
      ["task", "Stop by the bank"],
      ["track", "Run"],
      ["track", "Go to the gym"],
      ["track", "Floss"],
    ]);
    const proposal = (title: string) => rows.find((row) => row.title === title)!.proposal as { due_on?: string; started_on?: string };
    expect(proposal("Stop by the bank").due_on).toBe(tomorrow);
    // A future day said starts the track then; the habit's own weekday and a past day leave the entry's day.
    expect([proposal("Run").started_on, proposal("Go to the gym").started_on, proposal("Floss").started_on]).toEqual([tomorrow, TODAY, TODAY]);
  });

  test("3. in one entry, a task and a track offer alike do not knock each other out, in either order", async () => {
    const said = {
      mum: {
        items: [
          intention("Call mum", "I need to call mum", "need"),
          intention("Call mum every Sunday", "I'll call mum every Sunday", "plan", { recurrence: often({ pattern: "weekly_days", weekdays: ["sunday"], title: "Call mum" }) }),
        ],
      },
    };
    await read("I need to call mum. I'll call mum every Sunday.", said);
    expect((await suggestions("pending")).map((row) => [row.kind, row.title])).toEqual([["task", "Call mum"], ["track", "Call mum"]]);

    await db().updateTable("suggestions").set({ status: "withdrawn" }).execute();
    await read("Mum. I'll call mum every Sunday, and I need to call mum.", { Mum: { items: [...said.mum.items].reverse() } });
    expect((await suggestions("pending")).map((row) => [row.kind, row.title])).toEqual([["track", "Call mum"], ["task", "Call mum"]]);
  });

  test("4. a title longer than a track's is refused on accept, and createTrack refuses one on every path", async () => {
    await setUp();
    const row = await offer("Read 10 pages", {});
    const long = await api.post(`/api/suggestions/${row.id}/accept`, { changes: { title: "x".repeat(201) } });
    expect([long.status, long.json.message]).toEqual([422, "Keep the title to 200 characters."]);
    expect(await db().selectFrom("tracks").selectAll().execute()).toEqual([]);
    const { createTrack } = await import("../src/domain/tracks");
    await expect(createTrack({ kind: "daily", title: "y".repeat(201) }, TODAY)).rejects.toThrow("Keep the title to 200 characters.");
  });

  test("5. part of a shape is accepted when, with the rest of the proposal, it fits", async () => {
    await setUp();
    const row = await offer("Gym", { track_kind: "weekly", days_of_week: [1, 3] });
    const accepted = await api.post(`/api/suggestions/${row.id}/accept`, { changes: { track_kind: "weekly" , title: "Gym" } });
    expect(accepted.status).toBe(200);
    expect(accepted.json.track).toMatchObject({ kind: "weekly", days_of_week: [1, 3] });
    const swim = await offer("Swim", { track_kind: "weekly", days_of_week: [1, 3] });
    const counted = await api.post(`/api/suggestions/${swim.id}/accept`, { changes: { track_kind: "weekly", days_of_week: null, times_per_week: 2 } });
    expect(counted.json.track).toMatchObject({ days_of_week: null, times_per_week: 2 });
  });

  test("6. an offer waiting from an archived entry does not block; an accepted offer's track title does", async () => {
    await setUp();
    const said = (words: string, title: string) => ({ [words]: { items: [intention(title, words, "need", { recurrence: often({ pattern: "daily", title }) })] } });
    const hidden = await read("I need to floss every day.", said("I need to floss every day", "Floss"));
    await api.post(`/api/entries/${hidden.entry.id}/archive`);
    await read("Floss every day, I need to.", said("Floss every day", "Floss"));
    expect((await suggestions("pending")).map((row) => row.entry_id)).toEqual([hidden.entry.id, hidden.entry.id + 1]);

    // Accepted renamed, then archived by the owner: the new name is still what was decided lately.
    const row = await offer("Read 10 pages", {});
    const made = await api.post(`/api/suggestions/${row.id}/accept`, { changes: { title: "Evening reading" } });
    await api.patch(`/api/tracks/${made.json.track.id}`, { status: "archived" });
    const again = await read("I need some evening reading every day.", said("evening reading every day", "Evening reading"));
    expect(await skippedOf(again.entry)).toEqual([["Evening reading", "already accepted before"]]);
  });

  test("7. a re-read entry offers no track beside what was accepted from it; a forced re-run withdraws waiting offers under any version", async () => {
    const { entry } = await read(HABITS, habits, { versions: { propose: 2 } });
    const task = (await suggestions("pending")).find((row) => row.title === "Swim three times a week")!;
    await db().updateTable("suggestions").set({ status: "accepted", decided_at: new Date(Date.now() - 60 * 86_400_000) }).where("id", "=", task.id).execute();

    const llm = new RoutedLlm({ extraction: extracting(habits) });
    await ai.with({ llm }, () => process(entry, { trigger: "rerun", force: ["propose"] }));
    expect((await suggestions("pending")).filter((row) => row.kind === "track").map((row) => row.title)).toEqual(["Read 10 pages", "Go to the gym", "Scrolling after midnight"]);
    expect(await skippedOf(entry)).toContainEqual(["Swim", "already accepted from this entry"]);

    await ai.with({ llm }, () => process(entry, { trigger: "rerun", force: ["propose"], versions: { propose: 2 } }));
    expect((await suggestions("pending")).filter((row) => row.kind === "track")).toEqual([]);
  });
});

describe("extract v3's instructions", () => {
  test("2a: says what is not recurring and not a stop", async () => {
    const { readFile } = await import("node:fs/promises");
    const text = await readFile(new URL("../rulebooks/extract/v3.yml", import.meta.url), "utf8");
    for (const phrase of ["stop by", "stop at", "stop off", "for a particular day"]) expect(text).toContain(phrase);
  });
});
