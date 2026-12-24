import type { EntryChanges, TrackDetail } from "@second-self/shared";
import { sql } from "kysely";
import { beforeEach, describe, expect, test } from "vitest";
import { DONE_MATCH_SCHEMA, DONE_MATCH_SCHEMA_WITH_TRACKS } from "../src/ai/extraction-schemas";
import { AiError, ai } from "../src/ai";
import { db } from "../src/db";
import type { EntryRow, TrackRow } from "../src/db/schema";
import { acceptSuggestion, dismissSuggestion, reopenSuggestion } from "../src/domain/suggestions";
import { correctTranscript } from "../src/domain/transcripts";
import { createTrack, markDay, markDayFromEntry, unmarkDayFromEntry } from "../src/domain/tracks";
import { addDays, dayIn } from "../src/domain/when";
import { doneOn } from "../src/pipeline/propose";
import { RoutedLlm, extracting, item, when, type Found } from "./support/fake-extraction";
import { Client, activeMoments, client, createOwner, currentTranscriptOf, firstAsset, process, runsOf, textEntry } from "./support/helpers";
import { reloadEvent, reloadSuggestion, reloadTask } from "./support/phase2";

// Tracks, piece 4: what an entry says was done ticks your tracks, on the day it
// happened, when it is certain (propose@4). Anything probable is a done check
// in the inbox, which nothing applies until you confirm it.

const TODAY = dayIn("UTC");
const YESTERDAY = addDays(TODAY, -1);

interface Said {
  target: string | (() => string);
  certainty?: string;
  amount?: number | null;
  state?: string;
}

/** A done-match handler that answers in propose@4's shape: for each thing done holding a phrase, these. */
function matchingTracks(byPhrase: Record<string, Said[]>) {
  return (input: string) => {
    const done = [...input.matchAll(/^(\d+)\. (.+)$/gm)];
    return {
      matches: done.flatMap((line) =>
        Object.entries(byPhrase)
          .filter(([phrase]) => line[2]!.includes(phrase))
          .flatMap(([, answers]) =>
            answers.map((answer) => ({
              done: Number(line[1]),
              target: typeof answer.target === "function" ? answer.target() : answer.target,
              certainty: answer.certainty ?? "certain",
              amount: answer.amount ?? null,
              state: answer.state ?? "",
              reason: "test",
            })),
          ),
      ),
    };
  };
}

const did = (text: string, quote: string, extra: Record<string, unknown> = {}) => item("accomplishment", text, quote, { tense: "past", ...extra });

async function read(body: string, found: Record<string, Found>, said: Record<string, Said[]>, options: { on?: string; versions?: { propose?: number }; llm?: RoutedLlm } = {}) {
  const llm = options.llm ?? new RoutedLlm({ extraction: extracting(found), done_match: matchingTracks(said) });
  const entry = await ai.with({ llm }, async () => process(await textEntry(body, options.on ?? TODAY), { versions: options.versions ?? {} }));
  return { entry, llm };
}

const track = (values: Record<string, unknown>): Promise<TrackRow> =>
  createTrack({ kind: "daily", title: "Gym", started_on: addDays(TODAY, -30), ...values } as Parameters<typeof createTrack>[0], TODAY);
const daysOf = (row: Pick<TrackRow, "id">) => db().selectFrom("track_days").selectAll().where("track_id", "=", row.id).orderBy("day").execute();
const checks = (status = "pending") => db().selectFrom("suggestions").selectAll().where("kind", "=", "done_check").where("status", "=", status).orderBy("id").execute();
const output = async (entry: Pick<EntryRow, "id">) => (await runsOf(entry, "propose")).at(-1)!.output as { evening_match: Record<string, any> };

const GYM = { gym: { items: [did("Went to the gym", "went to the gym")] } };
const GYM_YESTERDAY = { gym: { items: [did("Went to the gym", "went to the gym yesterday", { when: when({ words: "yesterday", day: "yesterday" }) })] } };

describe("propose@4: an entry ticks a track", () => {
  test("a certain match ticks the entry's day, from the entry, pointing at the passage; the run records it", async () => {
    const gym = await track({});
    const { entry, llm } = await read("I went to the gym, finally.", GYM, { gym: [{ target: () => `track:${gym.id}` }] });
    const [moment] = await activeMoments(entry);
    expect((await daysOf(gym)).map((row) => [row.day, row.state, row.source, row.moment_id])).toEqual([[TODAY, "kept", "entry", moment!.id]]);

    const call = llm.calls.find((made) => made.name === "done_match")!;
    expect(call.input).toContain(`track:${gym.id} - Gym (daily)`);
    expect(call.input).toMatch(new RegExp(`^1\\. Went to the gym .*\\[day: \\w+ ${TODAY}\\]$`, "m"));
    expect(JSON.parse(JSON.stringify(call.schema))).toEqual(JSON.parse(JSON.stringify(DONE_MATCH_SCHEMA_WITH_TRACKS)));
    const run = (await runsOf(entry, "propose")).at(-1)!;
    expect(run.rule_version).toBe("propose@4");
    const [day] = await daysOf(gym);
    expect((await output(entry)).evening_match.track_ticks).toEqual([{ item_id: expect.any(Number), track_id: gym.id, track_day_id: day!.id, day: TODAY, title: "Gym", state: "kept", amount: null, reason: "test" }]);
    expect(await checks()).toEqual([]);
  });

  test("'yesterday' ticks yesterday; a weekday is the one just gone", async () => {
    const gym = await track({});
    await read("I went to the gym yesterday.", GYM_YESTERDAY, { gym: [{ target: () => `track:${gym.id}` }] });
    expect((await daysOf(gym)).map((row) => row.day)).toEqual([YESTERDAY]);

    const said = (day: string) => ({ details: { when: when({ day }) } });
    expect(doneOn(said("monday"), "2026-12-04")).toBe("2026-11-30"); // a Friday: Monday just gone
    expect(doneOn(said("friday"), "2026-12-04")).toBe("2026-12-04"); // said on a Friday: that day
    expect(doneOn(said(""), "2026-12-04")).toBe("2026-12-04");
    expect(doneOn(said("this_week"), "2026-12-04")).toBeNull();
  });

  test("no tick, no check: before the track started, more than 7 days before the entry, or an entry over 14 days old", async () => {
    const late = await track({ title: "Gym", started_on: TODAY });
    await read("I went to the gym yesterday.", GYM_YESTERDAY, { gym: [{ target: () => `track:${late.id}` }] });
    expect(await daysOf(late)).toEqual([]);

    const gym = await track({ title: "Gym again" });
    const old = { gym: { items: [did("Went to the gym", "went to the gym", { when: when({ day: "date", date_text: addDays(TODAY, -8) }) })] } };
    const { entry } = await read("I went to the gym on that day.", old, { gym: [{ target: () => `track:${gym.id}` }] });
    expect(await daysOf(gym)).toEqual([]);
    expect((await output(entry)).evening_match.not_matched).toContainEqual(expect.objectContaining({ target: `track:${gym.id}`, why_not: "more than 7 days before the entry" }));

    const longAgo = await read("I went to the gym, long ago.", GYM, { gym: [{ target: () => `track:${gym.id}` }] }, { on: addDays(TODAY, -20) });
    expect(longAgo.llm.count("done_match")).toBe(0);
    expect(await daysOf(gym)).toEqual([]);
    expect(await checks()).toEqual([]);
  });

  test("a day you marked yourself, kept or slipped, is left as it is, and nothing is asked", async () => {
    const gym = await track({});
    const coffee = await track({ kind: "avoid", title: "Coffee after 2" });
    await db().insertInto("track_days").values({ track_id: gym.id, day: TODAY, note: "Legs", source: "you" }).execute();
    await db().insertInto("track_days").values({ track_id: coffee.id, day: TODAY, state: "slipped", source: "you" }).execute();
    await read("I went to the gym. No coffee after lunch.", { gym: { items: [did("Went to the gym", "went to the gym"), did("No coffee after lunch", "No coffee after lunch")] } }, {
      gym: [{ target: () => `track:${gym.id}` }],
      coffee: [{ target: () => `track:${coffee.id}`, state: "kept" }],
    });
    expect((await daysOf(gym)).map((row) => [row.state, row.note, row.source])).toEqual([[null, "Legs", "you"]]);
    expect((await daysOf(coffee)).map((row) => [row.state, row.source])).toEqual([["slipped", "you"]]);
    expect(await checks()).toEqual([]);
  });

  test("an entry's mark never replaces one already there, and its undo never removes yours", async () => {
    const gym = await track({});
    const { entry } = await read("Nothing much.", {}, {});
    const [moment] = await activeMoments(entry);
    await db().insertInto("track_days").values({ track_id: gym.id, day: TODAY, note: "Legs", source: "you" }).execute();
    expect(await markDayFromEntry(gym, TODAY, { state: "kept", amount: null }, moment!.id, TODAY)).toBeNull();
    expect((await daysOf(gym)).map((row) => [row.state, row.note, row.source, row.moment_id])).toEqual([[null, "Legs", "you", null]]);

    // A day you took over still naming the passage (as rows marked before this piece can): yours.
    const [mine] = await db().insertInto("track_days").values({ track_id: gym.id, day: YESTERDAY, state: "kept", source: "you", moment_id: moment!.id }).returning("id").execute();
    expect(await unmarkDayFromEntry(mine!.id, [moment!.id])).toBe(false);
    expect(await daysOf(gym)).toHaveLength(2);
  });

  test("an avoid track is never ticked: a slip is a done check, a kept day asks nothing", async () => {
    const coffee = await track({ kind: "avoid", title: "Coffee after 2" });
    const found = { coffee: { items: [did("Had a coffee at 4", "Had a coffee at 4")] } };
    await read("Had a coffee at 4, oops.", found, { coffee: [{ target: () => `track:${coffee.id}`, state: "slipped" }] });
    expect(await daysOf(coffee)).toEqual([]);
    const [slip] = await checks();
    expect([slip!.title, slip!.proposal]).toEqual(["Had a coffee at 4", { target: "track", target_id: coffee.id, target_title: "Coffee after 2", day: TODAY, state: "slipped" }]);
    await acceptSuggestion(slip!.id);
    expect((await daysOf(coffee)).map((row) => [row.state, row.source])).toEqual([["slipped", "entry"]]);

    const tea = await track({ kind: "avoid", title: "Coffee in the evening" });
    await read("No coffee in the evening yesterday.", { "No coffee": { items: [did("No coffee in the evening", "No coffee in the evening", { when: when({ day: "yesterday" }) })] } }, {
      "No coffee": [{ target: () => `track:${tea.id}`, state: "kept" }],
    });
    // A kept day is kept already, so asking about it would change nothing: no question.
    expect((await checks()).filter((check) => check.proposal.target_id === tea.id)).toEqual([]);
    expect(await daysOf(tea)).toEqual([]);
  });

  test("a probable match on a track, a task or a planned item is a done check; yes applies it, no changes nothing", async () => {
    const gym = await track({});
    const task = await db().insertInto("tasks").values({ title: "Email the landlord about the heating", created_at: new Date(Date.now() - 86_400_000) }).returningAll().executeTakeFirstOrThrow();
    const run = await db().insertInto("events").values({ title: "Go for a run", date: TODAY, part_of_day: "morning" }).returningAll().executeTakeFirstOrThrow();
    const found = { gym: { items: [did("Did a workout", "did a workout"), did("Wrote to the landlord", "wrote to the landlord"), did("Jogged a bit", "jogged a bit")] } };
    const { entry } = await read("At the gym I did a workout, wrote to the landlord and jogged a bit.", found, {
      workout: [{ target: () => `track:${gym.id}`, certainty: "probable" }],
      landlord: [{ target: () => `task:${task.id}`, certainty: "probable" }],
      Jogged: [{ target: () => `event:${run.id}`, certainty: "probable" }],
    });
    expect(await daysOf(gym)).toEqual([]);
    expect([(await reloadTask(task.id)).status, (await reloadEvent(run.id)).status]).toEqual(["open", "planned"]);
    const made = await checks();
    expect(made.map((row) => row.proposal)).toEqual([
      { target: "track", target_id: gym.id, target_title: "Gym", day: TODAY },
      { target: "task", target_id: task.id, target_title: task.title, day: null },
      { target: "event", target_id: run.id, target_title: "Go for a run", day: null },
    ]);
    expect((await output(entry)).evening_match.done_checks).toHaveLength(3);

    await acceptSuggestion(made[0]!.id);
    expect((await daysOf(gym)).map((row) => [row.day, row.state, row.source])).toEqual([[TODAY, "kept", "entry"]]);
    await acceptSuggestion(made[1]!.id);
    const [moment] = await activeMoments(entry);
    expect(await reloadTask(task.id)).toMatchObject({ status: "done", done_source: "journal", done_moment_id: moment!.id });
    await dismissSuggestion(made[2]!.id);
    expect((await reloadEvent(run.id)).status).toBe("planned");

    // Undo of a confirmed check takes it back.
    await reopenSuggestion(made[0]!.id);
    expect(await daysOf(gym)).toEqual([]);
    await reopenSuggestion(made[1]!.id);
    expect((await reloadTask(task.id)).status).toBe("open");
  });

  test("confirming a check after you changed it by hand is refused, and changes nothing", async () => {
    const gym = await track({});
    const task = await db().insertInto("tasks").values({ title: "Email the landlord", created_at: new Date(Date.now() - 86_400_000) }).returningAll().executeTakeFirstOrThrow();
    await read("Did a workout and wrote to the landlord.", { workout: { items: [did("Did a workout", "Did a workout"), did("Wrote to the landlord", "wrote to the landlord")] } }, {
      workout: [{ target: () => `track:${gym.id}`, certainty: "probable" }],
      landlord: [{ target: () => `task:${task.id}`, certainty: "probable" }],
    });
    const [onTrack, onTask] = await checks();
    await db().insertInto("track_days").values({ track_id: gym.id, day: TODAY, note: "rest day", source: "you" }).execute();
    await db().updateTable("tasks").set({ status: "dropped" }).where("id", "=", task.id).execute();

    const http = await signedIn();
    expect((await http.post(`/api/suggestions/${onTrack!.id}/accept`)).status).toBe(409);
    expect((await http.post(`/api/suggestions/${onTask!.id}/accept`)).status).toBe(409);
    expect((await daysOf(gym)).map((row) => [row.state, row.note, row.source])).toEqual([[null, "rest day", "you"]]);
    expect((await reloadTask(task.id)).status).toBe("dropped");
    expect((await reloadSuggestion(onTrack!.id)).status).toBe("pending");
  });

  test("a goal is never closed by an entry: closing one step leaves the other steps and the goal open", async () => {
    const goal = await createTrack({ kind: "goal", title: "Run a marathon" }, TODAY);
    const step = await db().insertInto("tasks").values({ title: "Buy running shoes", track_id: goal.id, created_at: new Date(Date.now() - 86_400_000) }).returningAll().executeTakeFirstOrThrow();
    const other = await db().insertInto("tasks").values({ title: "Sign up for the race", track_id: goal.id, created_at: new Date(Date.now() - 86_400_000) }).returningAll().executeTakeFirstOrThrow();
    const { llm } = await read("Bought running shoes today.", { shoes: { items: [did("Bought running shoes", "Bought running shoes")] } }, {
      shoes: [{ target: () => `task:${step.id}` }, { target: () => `track:${goal.id}` }],
    });
    expect(llm.calls.find((made) => made.name === "done_match")!.input).not.toContain(`track:${goal.id}`);
    expect([(await reloadTask(step.id)).status, (await reloadTask(other.id)).status]).toEqual(["done", "open"]);
    const after = await db().selectFrom("tracks").selectAll().where("id", "=", goal.id).executeTakeFirstOrThrow();
    expect(after.status).toBe("active");
    expect(await daysOf(goal)).toEqual([]);
  });

  test("a weekly track is ticked; a counted one only with the amount said, otherwise it is asked; said twice, ticked once", async () => {
    const swim = await track({ kind: "weekly", title: "Swim", times_per_week: 3 });
    const read10 = await track({ title: "Read", target_per_day: 10, unit: "pages" });
    const water = await track({ title: "Drink water", target_per_day: 8, unit: "glasses" });
    const found = {
      swim: {
        items: [did("Went for a swim", "went for a swim"), did("Swam again after work", "swam again after work"), did("Read 20 pages", "read 20 pages"), did("Drank water", "drank water")],
      },
    };
    const { llm } = await read("I went for a swim, swam again after work, read 20 pages and drank water.", found, {
      "Went for a swim": [{ target: () => `track:${swim.id}` }],
      "Swam again": [{ target: () => `track:${swim.id}` }],
      "Read 20": [{ target: () => `track:${read10.id}`, amount: 20 }],
      "Drank water": [{ target: () => `track:${water.id}` }],
    });
    const input = llm.calls.find((made) => made.name === "done_match")!.input;
    expect(input).toContain(`track:${swim.id} - Swim (weekly, 3 times a week)`);
    expect(input).toContain(`track:${read10.id} - Read (daily, 10 pages a day)`);
    expect((await daysOf(swim)).map((row) => [row.day, row.state, row.source])).toEqual([[TODAY, "kept", "entry"]]);
    expect((await daysOf(read10)).map((row) => [row.state, Number(row.amount), row.source])).toEqual([[null, 20, "entry"]]);
    expect(await daysOf(water)).toEqual([]);
    const [ask] = await checks();
    expect(ask!.proposal).toEqual({ target: "track", target_id: water.id, target_title: "Drink water", day: TODAY, amount: null });
    await acceptSuggestion(ask!.id);
    expect((await daysOf(water)).map((row) => Number(row.amount))).toEqual([8]); // yes: the full daily count
  });

  test("propose@3 is as before: no tracks asked about, the same schema, probable matches dropped", async () => {
    const gym = await track({});
    const task = await db().insertInto("tasks").values({ title: "Email the landlord", created_at: new Date(Date.now() - 86_400_000) }).returningAll().executeTakeFirstOrThrow();
    const { entry, llm } = await read(
      "Went to the gym and wrote to the landlord.",
      { gym: { items: [did("Went to the gym", "Went to the gym"), did("Wrote to the landlord", "wrote to the landlord")] } },
      { gym: [{ target: () => `track:${gym.id}` }], landlord: [{ target: () => `task:${task.id}`, certainty: "probable" }] },
      { versions: { propose: 3 } },
    );
    const call = llm.calls.find((made) => made.name === "done_match")!;
    expect(call.input).not.toContain("track:");
    expect(call.input).not.toContain("[day:");
    expect(call.input).toContain("Open tasks and planned items:");
    expect(JSON.parse(JSON.stringify(call.schema))).toEqual(JSON.parse(JSON.stringify(DONE_MATCH_SCHEMA)));
    expect(await daysOf(gym)).toEqual([]);
    expect(await checks()).toEqual([]);
    const match = (await output(entry)).evening_match;
    expect(match).not.toHaveProperty("track_ticks");
    expect(match).not.toHaveProperty("done_checks");
    expect((await runsOf(entry, "propose")).at(-1)!.rule_version).toBe("propose@3");
  });

  test("running the pass again ticks nothing twice and asks nothing twice", async () => {
    const gym = await track({});
    const run = await track({ title: "Run" });
    const found = { gym: { items: [did("Went to the gym", "went to the gym"), did("Jogged a bit", "jogged a bit")] } };
    const said = { gym: [{ target: () => `track:${gym.id}` }], Jogged: [{ target: () => `track:${run.id}`, certainty: "probable" }] };
    const llm = new RoutedLlm({ extraction: extracting(found), done_match: matchingTracks(said) });
    const { entry } = await read("I went to the gym and jogged a bit.", found, said, { llm });
    await ai.with({ llm }, () => process(entry, { force: ["propose"] }));
    await ai.with({ llm }, () => process(entry));
    expect(await daysOf(gym)).toHaveLength(1);
    expect(await checks()).toHaveLength(1);
  });
});

let owner: Awaited<ReturnType<typeof createOwner>> | null = null;
async function signedIn(): Promise<Client> {
  owner ??= await createOwner();
  const http = await client();
  await http.signIn(owner);
  return http;
}
beforeEach(() => {
  owner = null;
});

describe("what an entry changed, and undo", () => {
  test("lists the ticks and the waiting checks; undo clears exactly that day or reopens the task; after a hand change, 409", async () => {
    const http = await signedIn();
    const gym = await track({});
    const yoga = await track({ title: "Yoga" });
    const task = await db().insertInto("tasks").values({ title: "Email the landlord about the heating", created_at: new Date(Date.now() - 86_400_000) }).returningAll().executeTakeFirstOrThrow();
    const found = { gym: { items: [did("Went to the gym", "went to the gym"), did("Sent the landlord the email about the heating", "sent the landlord the email"), did("Stretched", "stretched")] } };
    const { entry } = await read("I went to the gym, sent the landlord the email and stretched.", found, {
      "Went to the gym": [{ target: () => `track:${gym.id}` }],
      "Sent the landlord": [{ target: () => `task:${task.id}` }],
      Stretched: [{ target: () => `track:${yoga.id}`, certainty: "probable" }],
    });
    await db().insertInto("track_days").values({ track_id: gym.id, day: YESTERDAY, state: "kept", source: "you" }).execute();
    const [tick] = (await daysOf(gym)).filter((row) => row.source === "entry");

    const changes = (await http.get<EntryChanges>(`/api/entries/${entry.id}/changes`)).json;
    expect(changes.ticks.map((made) => [made.kind, made.id, made.title, made.day, made.quote, made.undone])).toEqual([
      ["task", task.id, task.title, null, "sent the landlord the email", false],
      ["track_day", tick!.id, "Gym", TODAY, "went to the gym", false],
    ]);
    expect(changes.checks.map((check) => [check.kind, check.title, check.proposal.target_id])).toEqual([["done_check", "Stretched", yoga.id]]);

    // The track screen shows where a day came from.
    const detail = (await http.get<TrackDetail>(`/api/tracks/${gym.id}`)).json;
    const [moment] = await activeMoments(entry);
    expect(detail.days.map((day) => [day.day, day.source, day.moment])).toEqual([
      [YESTERDAY, "you", null],
      [TODAY, "entry", { moment_id: moment!.id, entry_id: entry.id, quote: moment!.text }],
    ]);

    const undone = await http.post<EntryChanges>(`/api/entries/${entry.id}/changes/undo`, { kind: "track_day", id: tick!.id });
    expect(undone.status).toBe(200);
    expect((await daysOf(gym)).map((row) => [row.day, row.source])).toEqual([[YESTERDAY, "you"]]);
    expect(undone.json.ticks.find((made) => made.kind === "track_day")!.undone).toBe(true);
    expect((await http.post(`/api/entries/${entry.id}/changes/undo`, { kind: "track_day", id: tick!.id })).status).toBe(409);

    expect((await http.post(`/api/entries/${entry.id}/changes/undo`, { kind: "task", id: task.id })).status).toBe(200);
    expect(await reloadTask(task.id)).toMatchObject({ status: "open", done_source: null, done_moment_id: null, done_at: null });

    // Something you changed by hand since is yours: undo leaves it.
    const third = await track({ title: "Walk" });
    const { entry: later } = await read("I went for a walk.", { walk: { items: [did("Went for a walk", "went for a walk")] } }, { walk: [{ target: () => `track:${third.id}` }] });
    const [walked] = await daysOf(third);
    expect((await http.request("PUT", `/api/tracks/${third.id}/days/${TODAY}`, { body: { note: "long one" } })).status).toBe(200);
    expect((await http.post(`/api/entries/${later.id}/changes/undo`, { kind: "track_day", id: walked!.id })).status).toBe(409);
    expect((await daysOf(third)).map((row) => [row.source, row.note, row.moment_id])).toEqual([["you", "long one", null]]);

    // Only what this entry ticked.
    expect((await http.post(`/api/entries/${entry.id}/changes/undo`, { kind: "track_day", id: walked!.id })).status).toBe(404);
  });
});

describe("an entry read again", () => {
  const EMAIL = did("Sent the landlord the email about the heating", "sent the landlord the email");
  const FOUND = { gym: { items: [did("Went to the gym", "went to the gym")] }, landlord: { items: [EMAIL] } };
  const newTask = () =>
    db().insertInto("tasks").values({ title: "Email the landlord about the heating", created_at: new Date(Date.now() - 3 * 86_400_000) }).returningAll().executeTakeFirstOrThrow();
  /** The whole model, so each reading of the entry answers alike. */
  const model = (gym: TrackRow, task?: { id: number }) =>
    new RoutedLlm({
      extraction: extracting(FOUND),
      done_match: matchingTracks({ "Went to the gym": [{ target: () => `track:${gym.id}` }], ...(task ? { "Sent the landlord": [{ target: () => `task:${task.id}` }] } : {}) }),
    });
  const moveTo = async (entry: Pick<EntryRow, "id">, day: string, llm: RoutedLlm) => {
    await db().updateTable("entries").set({ occurred_on: day }).where("id", "=", entry.id).execute();
    return ai.with({ llm }, () => process(entry, { trigger: "correction", force: ["extract", "propose"] }));
  };
  const reword = async (entry: Pick<EntryRow, "id">, text: string, llm: RoutedLlm) => {
    await correctTranscript(await currentTranscriptOf(await firstAsset(entry)), text);
    return ai.with({ llm }, () => process(entry, { trigger: "correction" }));
  };
  const days = async (row: TrackRow) => (await daysOf(row)).map((made) => made.day);

  test("a tick or a closed task you undid is not done again, nor asked about", async () => {
    const http = await signedIn();
    const gym = await track({});
    const task = await newTask();
    const llm = model(gym, task);
    const { entry } = await read("I went to the gym and sent the landlord the email.", {}, {}, { llm });
    const [tick] = await daysOf(gym);
    expect((await http.post(`/api/entries/${entry.id}/changes/undo`, { kind: "track_day", id: tick!.id })).status).toBe(200);
    expect((await http.post(`/api/entries/${entry.id}/changes/undo`, { kind: "task", id: task.id })).status).toBe(200);

    await ai.with({ llm }, () => process(entry, { force: ["extract", "propose"] }));
    expect(await daysOf(gym)).toEqual([]);
    expect((await reloadTask(task.id)).status).toBe("open");
    expect(await checks()).toEqual([]);

    // Another entry may still say so.
    await read("Back again: I went to the gym.", {}, {}, { llm });
    expect(await days(gym)).toEqual([TODAY]);
  });

  test("a tick you cleared or a task you reopened by hand is not done again either", async () => {
    const http = await signedIn();
    const gym = await track({});
    const task = await newTask();
    const llm = model(gym, task);
    const { entry } = await read("I went to the gym and sent the landlord the email.", {}, {}, { llm });
    await markDay(gym.id, TODAY, { state: null }, TODAY);
    expect((await http.patch(`/api/tasks/${task.id}`, { status: "open" })).status).toBe(200);

    await ai.with({ llm }, () => process(entry, { force: ["extract", "propose"] }));
    expect(await daysOf(gym)).toEqual([]);
    expect((await reloadTask(task.id)).status).toBe("open");
  });

  test("a day two entries said, before that was recorded, is kept when one is put right", async () => {
    const gym = await track({});
    const llm = model(gym);
    const { entry } = await read("I went to the gym.", {}, {}, { llm });
    const other = await read("Good day. I went to the gym.", {}, {}, { llm });
    await sql`UPDATE pipeline_runs SET output = output #- '{evening_match,also_said}' WHERE entry_id = ${other.entry.id} AND pass = 'propose'`.execute(db());
    await moveTo(entry, YESTERDAY, llm);
    expect([...(await days(gym))].sort()).toEqual([YESTERDAY, TODAY]);
  });

  test("a date put right moves the tick: one row, on the new day; that is not an undo of yours", async () => {
    const gym = await track({});
    const llm = model(gym);
    const { entry } = await read("I went to the gym.", {}, {}, { llm });
    await moveTo(entry, YESTERDAY, llm);
    expect(await days(gym)).toEqual([YESTERDAY]);
    const http = await signedIn();
    const { ticks } = (await http.get<EntryChanges>(`/api/entries/${entry.id}/changes`)).json;
    expect(ticks.map((made) => [made.day, made.undone])).toEqual([[YESTERDAY, false]]);
    await moveTo(entry, TODAY, llm);
    expect(await days(gym)).toEqual([TODAY]);
  });

  test("a claim corrected away takes its tick and its closed task with it", async () => {
    const gym = await track({});
    const task = await newTask();
    const llm = model(gym, task);
    const { entry } = await read("I went to the gym and sent the landlord the email.", {}, {}, { llm });
    expect([await days(gym), (await reloadTask(task.id)).status]).toEqual([[TODAY], "done"]);
    await reword(entry, "I stayed at home all day.", llm);
    expect([await days(gym), (await reloadTask(task.id)).status]).toEqual([[], "open"]);
  });

  test("a reading that still says so keeps the same tick and closing time, pointing at the passage as it is now", async () => {
    const gym = await track({});
    const task = await newTask();
    const llm = model(gym, task);
    const { entry } = await read("I went to the gym and sent the landlord the email.", {}, {}, { llm });
    const [before] = await daysOf(gym);
    const closed = await reloadTask(task.id);
    await reword(entry, "Today I went to the gym and sent the landlord the email.", llm);
    await ai.with({ llm }, () => process(entry, { force: ["extract", "propose"] }));
    const [moment] = await activeMoments(entry);
    expect((await daysOf(gym)).map((row) => [row.id, row.day, row.moment_id])).toEqual([[before!.id, TODAY, moment!.id]]);
    expect(await reloadTask(task.id)).toMatchObject({ status: "done", done_at: closed.done_at, done_moment_id: moment!.id });
    // Said to be only probable this time: it stays, and is not asked about.
    llm.handlers.done_match = matchingTracks({ "Went to the gym": [{ target: () => `track:${gym.id}`, certainty: "probable" }], "Sent the landlord": [{ target: () => `task:${task.id}`, certainty: "probable" }] });
    await ai.with({ llm }, () => process(entry, { force: ["extract", "propose"] }));
    expect([await days(gym), (await reloadTask(task.id)).status, await checks()]).toEqual([[TODAY], "done", []]);
  });

  test("a reading with no answer takes nothing back", async () => {
    const gym = await track({});
    const task = await newTask();
    const llm = model(gym, task);
    const { entry } = await read("I went to the gym and sent the landlord the email.", {}, {}, { llm });
    const stands = async () => expect([await days(gym), (await reloadTask(task.id)).status]).toEqual([[TODAY], "done"]);
    const refuse = () => {
      throw new AiError("no answer");
    };
    // The match fails, the match is not what was asked for, the extraction fails, and there is no model at all.
    await ai.with({ llm: new RoutedLlm({ extraction: extracting(FOUND), done_match: refuse }) }, () => process(entry, { force: ["extract", "propose"] }));
    await stands();
    await ai.with({ llm: new RoutedLlm({ extraction: extracting(FOUND), done_match: () => ({}) }) }, () => process(entry, { force: ["extract", "propose"] }));
    await stands();
    await reword(entry, "I went to the gym, and sent the landlord the email.", new RoutedLlm({ extraction: refuse }));
    await stands();
    await correctTranscript(await currentTranscriptOf(await firstAsset(entry)), "Well, I went to the gym and sent the landlord the email.");
    await process(entry, { trigger: "correction" });
    await stands();
    // Read at last, it says something else.
    await reword(entry, "I stayed at home all day.", llm);
    expect([await days(gym), (await reloadTask(task.id)).status]).toEqual([[], "open"]);
  });

  test("a date put right while the month's budget is used up: the tick stays until the retry moves it", async () => {
    const gym = await track({});
    const llm = model(gym);
    const { entry } = await read("I went to the gym.", {}, {}, { llm });
    globalThis.process.env.AI_MONTHLY_LIMIT_USD = "0.000001";
    try {
      const paused = await moveTo(entry, YESTERDAY, llm);
      expect([paused.status, await days(gym)]).toEqual(["failed", [TODAY]]);
    } finally {
      delete globalThis.process.env.AI_MONTHLY_LIMIT_USD;
    }
    await ai.with({ llm }, () => process(entry));
    expect(await days(gym)).toEqual([YESTERDAY]);
    // Settled: nothing more is asked.
    const asked = llm.count("done_match");
    await ai.with({ llm }, () => process(entry));
    expect(llm.count("done_match")).toBe(asked);
  });

  test("a track paused since keeps its tick; a typo in an entry too old to match keeps it, its date put right does not", async () => {
    const gym = await track({});
    const llm = model(gym);
    const { entry } = await read("I went to the gym.", {}, {}, { llm });
    await db().updateTable("tracks").set({ status: "paused" }).where("id", "=", gym.id).execute();
    await reword(entry, "I went to the gym!", llm);
    expect(await days(gym)).toEqual([TODAY]);

    await db().updateTable("tracks").set({ status: "active" }).where("id", "=", gym.id).execute();
    const old = addDays(TODAY, -20);
    await db().updateTable("entries").set({ occurred_on: old }).where("id", "=", entry.id).execute();
    await db().updateTable("track_days").set({ day: old }).where("track_id", "=", gym.id).execute();
    await reword(entry, "I went to the gym.", llm);
    expect(await days(gym)).toEqual([old]);
    await moveTo(entry, addDays(TODAY, -21), llm);
    expect(await days(gym)).toEqual([]);
  });

  test("what you confirmed or changed by hand is left alone", async () => {
    const gym = await track({});
    const swim = await track({ title: "Swim" });
    const task = await newTask();
    const llm = new RoutedLlm({
      extraction: extracting({ gym: { items: [did("Went to the gym", "went to the gym"), did("Swam", "swam")] }, landlord: { items: [EMAIL] } }),
      done_match: matchingTracks({
        "Went to the gym": [{ target: () => `track:${gym.id}` }],
        Swam: [{ target: () => `track:${swim.id}`, certainty: "probable" }],
        "Sent the landlord": [{ target: () => `task:${task.id}`, certainty: "probable" }],
      }),
    });
    const { entry } = await read("I went to the gym, swam and sent the landlord the email.", {}, {}, { llm });
    for (const check of await checks()) await acceptSuggestion(check.id);
    const http = await signedIn();
    expect((await http.request("PUT", `/api/tracks/${gym.id}/days/${TODAY}`, { body: { note: "Legs" } })).status).toBe(200);
    await reword(entry, "I stayed at home all day.", llm);
    expect([await days(gym), await days(swim), (await reloadTask(task.id)).status]).toEqual([[TODAY], [TODAY], "done"]);
  });

  test("two entries that say the same day: putting one right leaves the day to the other, which can undo it", async () => {
    const gym = await track({});
    const llm = model(gym);
    const { entry: first } = await read("I went to the gym.", {}, {}, { llm });
    const { entry: second } = await read("Tired: I went to the gym this morning.", {}, {}, { llm });
    const third = (await read("I went to the gym with Dan.", {}, {}, { llm })).entry;
    await reword(third, "I met Dan.", llm); // no longer says so: not handed the day
    await reword(first, "I stayed at home all day.", llm);
    const [passage] = await activeMoments(second);
    expect((await daysOf(gym)).map((row) => [row.day, row.moment_id])).toEqual([[TODAY, passage!.id]]);

    const http = await signedIn();
    const { ticks } = (await http.get<EntryChanges>(`/api/entries/${second.id}/changes`)).json;
    expect(ticks.map((made) => [made.kind, made.day, made.undone])).toEqual([["track_day", TODAY, false]]);
    expect((await http.post(`/api/entries/${second.id}/changes/undo`, { kind: "track_day", id: ticks[0]!.id })).status).toBe(200);
    expect(await daysOf(gym)).toEqual([]);
  });
});
