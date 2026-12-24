import { MAX_ECHOES } from "@second-self/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ai } from "../src/ai";
import { db, vector } from "../src/db";
import type { EntryRow } from "../src/db/schema";
import { FakeEmbedding } from "./support/fake-ai";
import { addAsset, Client, client, createOwner, textEntry } from "./support/helpers";
import { passage, type Passage } from "./support/phase2";

let api: Client;

beforeEach(async () => {
  api = await client();
  await api.signIn(await createOwner());
});

afterEach(() => {
  vi.useRealTimers();
});

/** Noon in UTC on that day, which is also the owner's time zone unless a test changes it. */
function itIs(day: string): void {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${day}T12:00:00Z`) });
}

async function archive(entry: Pick<EntryRow, "id">): Promise<void> {
  await db().updateTable("entries").set({ archived_at: new Date() }).where("id", "=", entry.id).execute();
}

describe("the year", () => {
  const year = async (query = "") => (await api.get(`/api/look-back/year${query}`)).json;

  test("an empty journal is this year with nothing in it", async () => {
    itIs("2026-11-28");
    expect(await year()).toEqual({ year: 2026, today: "2026-11-28", years: [], days: [] });
  });

  test("entries and words are summed per day, in date order, for that year only", async () => {
    itIs("2026-11-28");
    await passage("one two\n three\t four  ", "2026-03-02");
    await passage("five six", "2026-03-02");
    await passage("  \n ", "2026-01-01");
    await passage("the last day", "2026-12-31");
    await passage("another year", "2024-12-31");
    await passage("and another", "2025-01-01");
    await textEntry("not read yet", "2026-02-01");

    expect(await year()).toEqual({
      year: 2026,
      today: "2026-11-28",
      years: [2026, 2025, 2024],
      days: [
        { date: "2026-01-01", entries: 1, words: 0 },
        { date: "2026-02-01", entries: 1, words: 0 },
        { date: "2026-03-02", entries: 2, words: 6 },
        { date: "2026-12-31", entries: 1, words: 3 },
      ],
    });
    expect(await year("?year=2024")).toMatchObject({ year: 2024, today: "2026-11-28", days: [{ date: "2024-12-31", entries: 1, words: 2 }] });
    expect(await year("?year=1999")).toMatchObject({ year: 1999, years: [2026, 2025, 2024], days: [] });
  });

  test("an addition adds its words, not another entry, and a replaced transcript counts for nothing", async () => {
    itIs("2026-11-28");
    const { entry, moment } = await passage("one two three", "2026-03-02");
    const added = await addAsset(entry, { kind: "text", body: "four five", role: "addition", position: 1 });
    await db().insertInto("transcripts").values({ entry_id: entry.id, asset_id: added.id, version: 1, source: "typed", text: "four five" }).execute();
    await db().updateTable("transcripts").set({ current: false }).where("id", "=", moment.transcript_id).execute();
    await db().insertInto("transcripts").values({ entry_id: entry.id, asset_id: moment.asset_id, version: 2, source: "user", text: "one" }).execute();
    expect((await year()).days).toEqual([{ date: "2026-03-02", entries: 1, words: 3 }]);
  });

  test("archived entries are left out of the days and the years", async () => {
    itIs("2026-11-28");
    await passage("kept", "2026-03-02");
    await archive((await passage("put away", "2026-03-02")).entry);
    await archive((await passage("put away", "2020-03-02")).entry);
    expect(await year()).toMatchObject({ years: [2026], days: [{ date: "2026-03-02", entries: 1, words: 1 }] });
  });

  test("today and the current year are the owner's own", async () => {
    await api.patch("/api/account", { time_zone: "Asia/Jerusalem" });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-31T22:30:00Z") });
    expect(await year()).toMatchObject({ year: 2027, today: "2027-01-01" });
  });

  test("something that is not a year is refused", async () => {
    for (const bad of ["1899", "10000", "2026.5", "abc", "", "-2026", "2e3", "2025&year=2026"]) {
      const response = await api.get(`/api/look-back/year?year=${bad}`);
      expect([bad, response.status, response.json.error]).toEqual([bad, 422, "invalid"]);
    }
    expect((await api.get("/api/look-back/year?year=1900")).status).toBe(200);
    expect((await api.get("/api/look-back/year?year=9999")).status).toBe(200);
  });
});

describe("on this day", () => {
  const memories = async () =>
    (await api.get("/api/look-back/today")).json.memories.map((memory: any) => [memory.span.count, memory.span.unit, memory.date, memory.entries.map((entry: any) => entry.id)]);

  test("an empty journal has no memories", async () => {
    itIs("2026-11-28");
    expect((await api.get("/api/look-back/today")).json).toEqual({ today: "2026-11-28", memories: [] });
  });

  test("a week, the months and every year back, furthest first, and nothing in between", async () => {
    itIs("2026-11-28");
    const on = async (day: string) => (await passage(`Written on ${day}`, day)).entry.id;
    const week = await on("2026-11-21");
    const month = await on("2026-10-28");
    const three = await on("2026-08-28");
    const six = await on("2026-05-28");
    const one = await on("2025-11-28");
    const eleven = await on("2015-11-28");
    const second = await on("2015-11-28");
    for (const other of ["2026-11-28", "2026-11-27", "2026-09-28", "2025-11-27", "2024-11-29", "2027-11-28"]) await on(other);
    await archive({ id: await on("2025-11-28") });
    await archive({ id: await on("2010-11-28") });

    expect(await memories()).toEqual([
      [11, "year", "2015-11-28", [second, eleven]],
      [1, "year", "2025-11-28", [one]],
      [6, "month", "2026-05-28", [six]],
      [3, "month", "2026-08-28", [three]],
      [1, "month", "2026-10-28", [month]],
      [1, "week", "2026-11-21", [week]],
    ]);
    const { json } = await api.get("/api/look-back/today");
    const listed = (await api.get("/api/entries?on=2025-11-28")).json.entries;
    expect(json.memories[1].entries).toEqual(listed);
  });

  test("a month back from a day that month did not have is its last day", async () => {
    itIs("2026-03-31");
    const { entry } = await passage("The end of February", "2026-02-28");
    expect(await memories()).toEqual([[1, "month", "2026-02-28", [entry.id]]]);
  });

  test("29 February is remembered on the 28th in a year without one, and not in a year with one", async () => {
    const leap = (await passage("Leap day", "2020-02-29")).entry.id;
    const before = (await passage("The day before", "2020-02-28")).entry.id;
    const older = (await passage("An older leap day", "2016-02-29")).entry.id;

    itIs("2022-02-28");
    expect(await memories()).toEqual([
      [6, "year", "2016-02-29", [older]],
      [2, "year", "2020-02-28", [before]],
      [2, "year", "2020-02-29", [leap]],
    ]);
    itIs("2024-02-28");
    expect(await memories()).toEqual([[4, "year", "2020-02-28", [before]]]);
    itIs("2024-02-29");
    expect(await memories()).toEqual([
      [8, "year", "2016-02-29", [older]],
      [4, "year", "2020-02-29", [leap]],
    ]);
  });

  test("29 February looks back to the 28th of years without one", async () => {
    const { entry } = await passage("The last of February", "2023-02-28");
    itIs("2024-02-29");
    expect(await memories()).toEqual([[1, "year", "2023-02-28", [entry.id]]]);
  });
});

describe("a day at random", () => {
  const random = async (query = "") => (await api.get(`/api/look-back/random${query}`)).json.day;

  test("no day when the journal is empty, or nothing in it is old enough or unarchived", async () => {
    itIs("2026-11-28");
    expect((await api.get("/api/look-back/random")).json).toEqual({ day: null });
    await passage("Thirteen days ago", "2026-11-15");
    await archive((await passage("Put away", "2026-01-01")).entry);
    expect(await random()).toBeNull();
  });

  test("a day exactly fourteen days old will do, with all its entries as the timeline orders them", async () => {
    itIs("2026-11-28");
    const first = await passage("First", "2026-11-14");
    const second = await passage("Second", "2026-11-14");
    await archive((await passage("Put away", "2026-11-14")).entry);
    const day = await random();
    expect([day.date, day.entries.map((entry: any) => entry.id)]).toEqual(["2026-11-14", [second.entry.id, first.entry.id]]);
  });

  test("the day on screen is not picked again while there is another", async () => {
    itIs("2026-11-28");
    await passage("Only", "2026-01-01");
    expect((await random("?not=2026-01-01")).date).toBe("2026-01-01");
    await passage("Other", "2026-01-02");
    for (let round = 0; round < 12; round += 1) expect((await random("?not=2026-01-01")).date).toBe("2026-01-02");
  });

  test("every day is picked sooner or later", async () => {
    itIs("2026-11-28");
    for (const day of ["2026-01-01", "2026-01-02", "2025-06-01"]) await passage("Something", day);
    const seen = new Set<string>();
    for (let round = 0; round < 60; round += 1) seen.add((await random()).date);
    expect([...seen].sort()).toEqual(["2025-06-01", "2026-01-01", "2026-01-02"]);
  });

  test("a day that is not one is refused", async () => {
    for (const bad of ["2026-02-30", "yesterday", ""]) expect((await api.get(`/api/look-back/random?not=${bad}`)).status).toBe(422);
  });
});

describe("echoes", () => {
  const MODEL = "fake-embedding";
  const LONG = "A passage long enough to be worth hearing again, ";
  // The stand-in's limit is 0.75, so an echo is within 0.6.
  const at = (distance: number) => [1 - distance, Math.sqrt(1 - (1 - distance) ** 2)];

  // Each on a day of its own unless a test says which: a day does not echo itself.
  let days = 0;
  const nextDay = () => new Date(Date.UTC(2026, 0, 1 + days++)).toISOString().slice(0, 10);

  async function placed(text: string, embedding: number[], values: { model?: string; on?: string } = {}): Promise<Passage> {
    const made = await passage(text, values.on ?? nextDay());
    await db().updateTable("moments").set({ embedding: vector(embedding), embedding_model: values.model ?? MODEL }).where("id", "=", made.moment.id).execute();
    return made;
  }

  /** Another moment on the same entry. */
  async function another(of: Passage, text: string, embedding: number[]): Promise<number> {
    const { entry_id, asset_id, transcript_id } = of.moment;
    const row = await db()
      .insertInto("moments")
      .values({ entry_id, asset_id, transcript_id, position: 1, start_char: 0, end_char: text.length, text, embedding: vector(embedding), embedding_model: MODEL })
      .returning("id")
      .executeTakeFirstOrThrow();
    return row.id;
  }

  async function echoes(of: Passage, embedding: FakeEmbedding | null = new FakeEmbedding()): Promise<any[]> {
    const response = await ai.with({ embedding }, () => api.get(`/api/entries/${of.entry.id}/echoes`));
    expect(response.status).toBe(200);
    return response.json.echoes;
  }
  const ids = (found: any[]) => found.map((echo) => echo.entry.id);

  test("the closest passages of other entries, closest first, without asking the model", async () => {
    const here = await placed(`${LONG}here`, [1, 0]);
    const far = await placed(`${LONG}far`, at(0.59));
    const near = await placed(`${LONG}near`, at(0.1), { on: "2025-05-05" });
    await db().updateTable("moments").set({ label: "Near" }).where("id", "=", near.moment.id).execute();
    await placed(`${LONG}too far for an echo, though search would take it`, at(0.65));

    const embedding = new FakeEmbedding();
    const embed = vi.spyOn(embedding, "embed");
    const found = await echoes(here, embedding);
    expect(ids(found)).toEqual([near.entry.id, far.entry.id]);
    expect(found[0]).toEqual({
      moment_id: here.moment.id,
      moment: { id: near.moment.id, text: `${LONG}near`, label: "Near" },
      entry: { id: near.entry.id, kind: "text", occurred_on: "2025-05-05" },
    });
    expect(embed).not.toHaveBeenCalled();
  });

  test("one for each other entry, its closest pair, and no more than the most", async () => {
    const here = await placed(`${LONG}here`, [1, 0]);
    const mine = await another(here, `${LONG}also here`, [0, 1]);
    const other = await placed(`${LONG}other`, at(0.3));
    const closest = await another(other, `${LONG}other again`, [0.05, 1]);
    const found = await echoes(here);
    expect(found.map((echo) => [echo.moment_id, echo.moment.id])).toEqual([[mine, closest]]);

    for (let more = 0; more < MAX_ECHOES; more += 1) await placed(`${LONG}${more}`, at(0.2 + more / 100));
    const most = await echoes(here);
    expect(most).toHaveLength(MAX_ECHOES);
    expect(most[0].entry.id).toBe(other.entry.id);
  });

  test("other entries of the same day are not echoes of it", async () => {
    const here = await placed(`${LONG}here`, [1, 0], { on: "2026-03-02" });
    await placed(`${LONG}later that day`, [1, 0], { on: "2026-03-02" });
    const other = await placed(`${LONG}the day after`, at(0.2), { on: "2026-03-03" });
    expect(ids(await echoes(here))).toEqual([other.entry.id]);
  });

  test("a very long entry is heard through its twenty longest passages", async () => {
    const here = await placed(`${LONG}the shortest`, [0, 1]);
    for (let more = 0; more < 19; more += 1) await another(here, LONG + "x".repeat(50 + more), [1, 0]);
    const like = await placed(`${LONG}like the shortest`, [0, 1]);
    expect(ids(await echoes(here))).toEqual([like.entry.id]);
    await another(here, LONG + "x".repeat(100), [1, 0]);
    expect(await echoes(here)).toEqual([]);
  });

  test("archived entries, replaced moments, other models and zero vectors never answer", async () => {
    const here = await placed(`${LONG}here`, [1, 0]);
    await archive((await placed(`${LONG}archived`, [1, 0])).entry);
    const replaced = await placed(`${LONG}replaced`, [1, 0]);
    await db().updateTable("moments").set({ active: false }).where("id", "=", replaced.moment.id).execute();
    await placed(`${LONG}another model, another size`, [1, 0, 0], { model: "other-embedding" });
    await placed(`${LONG}nothing in it`, [0, 0]);
    await passage(`${LONG}never embedded`);
    expect(await echoes(here)).toEqual([]);

    const zero = await placed(`${LONG}zero itself`, [0, 0]);
    expect(await echoes(zero)).toEqual([]);

    await placed(`${LONG}a true echo`, [1, 0]);
    expect(await echoes(here)).toHaveLength(1);
    await db().updateTable("moments").set({ active: false }).where("id", "=", here.moment.id).execute();
    expect(await echoes(here)).toEqual([]);
  });

  test("a passage under forty characters is too short on either side", async () => {
    const here = await placed("x".repeat(40), [1, 0]);
    const short = await placed("y".repeat(39), [1, 0]);
    expect(await echoes(here)).toEqual([]);
    expect(await echoes(short)).toEqual([]);
    const enough = await placed("z".repeat(40), [1, 0]);
    expect(ids(await echoes(here))).toEqual([enough.entry.id]);
  });

  test("nothing without an embedding model, or with one that cannot be used", async () => {
    const here = await placed(`${LONG}here`, [1, 0]);
    await placed(`${LONG}there`, [1, 0]);
    expect(await echoes(here)).toHaveLength(1);
    expect(await echoes(here, null)).toEqual([]);

    process.env.AI_EMBEDDING = "nobody:fake-embedding";
    const response = await api.get(`/api/entries/${here.entry.id}/echoes`);
    expect([response.status, response.json]).toEqual([200, { echoes: [] }]);
  });

  test("an entry that does not exist is a 404", async () => {
    expect(await echoes(await passage("Exists", "2026-01-01"))).toEqual([]);
    for (const id of ["999", "abc", "99999999999999999999"]) expect((await api.get(`/api/entries/${id}/echoes`)).status).toBe(404);
  });
});

test("signed out, none of it can be read", async () => {
  const { entry } = await passage("Private", "2026-01-01");
  const stranger = await client();
  for (const url of ["/api/look-back/year", "/api/look-back/today", "/api/look-back/random", `/api/entries/${entry.id}/echoes`]) {
    expect([url, (await api.get(url)).status, (await stranger.get(url)).status]).toEqual([url, 200, 401]);
  }
});
