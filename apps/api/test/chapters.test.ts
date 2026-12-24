import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "../src/db";
import type { EntryRow } from "../src/db/schema";
import { addAsset, Client, client, createOwner, textEntry } from "./support/helpers";
import { entity, mention, passage } from "./support/phase2";

let api: Client;

beforeEach(async () => {
  api = await client();
  await api.signIn(await createOwner());
  itIs("2026-11-28");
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

async function chapter(title: string, starts_on: string, ends_on: string | null = null): Promise<any> {
  const response = await api.post("/api/chapters", { title, starts_on, ends_on });
  expect(response.status).toBe(201);
  return response.json.chapter;
}

const titles = (list: any) => list.chapters.map((one: any) => one.title);

describe("making and changing one", () => {
  test("a repeated save makes one chapter, a race included", async () => {
    const save = (client_uid: string, change = {}) => api.post("/api/chapters", { title: "Haifa", starts_on: "2024-03-01", client_uid, ...change });
    const first = await save("one");
    expect(first.status).toBe(201);
    expect(first.json.chapter).not.toHaveProperty("client_uid");
    const again = await save("one");
    expect([again.status, again.json]).toEqual([200, first.json]);

    const raced = await Promise.all([1, 2, 3, 4].map(() => save("two")));
    expect(raced.map((response) => response.status).sort()).toEqual([200, 200, 200, 201]);
    expect(new Set(raced.map((response) => response.json.chapter.id)).size).toBe(1);
    expect(await db().selectFrom("chapters").select("id").execute()).toHaveLength(2);

    // Without one, each save is its own.
    for (let round = 0; round < 2; round += 1) expect((await api.post("/api/chapters", { title: "Haifa", starts_on: "2024-03-01" })).status).toBe(201);
    expect(await db().selectFrom("chapters").select("id").execute()).toHaveLength(4);
  });

  test("a change cannot give one another save's id", async () => {
    const { id } = (await api.post("/api/chapters", { title: "Haifa", starts_on: "2024-03-01", client_uid: "mine" })).json.chapter;
    expect((await api.patch(`/api/chapters/${id}`, { title: "Changed", client_uid: "theirs" })).status).toBe(200);
    expect(await db().selectFrom("chapters").select(["title", "client_uid"]).execute()).toEqual([{ title: "Changed", client_uid: "mine" }]);
  });

  test("a chapter is kept as it was given, trimmed, with a blank note as none", async () => {
    const made = await api.post("/api/chapters", { title: "  Haifa  ", note: "By the sea.\nTwo rooms.", starts_on: "2024-03-01", ends_on: "2025-02-28" });
    expect([made.status, made.json]).toEqual([
      201,
      { chapter: { id: expect.any(Number), title: "Haifa", note: "By the sea.\nTwo rooms.", starts_on: "2024-03-01", ends_on: "2025-02-28", archived: false, entries: 0 } },
    ]);
    const open = await api.post("/api/chapters", { title: "Now", note: "  \n ", starts_on: "2026-01-01" });
    expect(open.json.chapter).toMatchObject({ note: null, ends_on: null });
    expect((await api.post("/api/chapters", { title: "A day", starts_on: "2026-01-01", ends_on: "2026-01-01" })).status).toBe(201);
  });

  test("what cannot be a chapter is refused in a sentence, and nothing is made", async () => {
    const good = { title: "Haifa", starts_on: "2024-03-01" };
    for (const [change, message] of [
      [{ title: "  " }, "Give the chapter a title of up to 200 letters."],
      [{ title: "x".repeat(201) }, "Give the chapter a title of up to 200 letters."],
      [{ starts_on: undefined }, "Say which day it starts, like 2026-11-30."],
      [{ starts_on: "2026-02-31" }, "Say which day it starts, like 2026-11-30."],
      [{ ends_on: "soon" }, "Say which day it ends, like 2026-11-30, or leave it open."],
      [{ note: "x".repeat(10_001) }, "Keep the note under 10,000 letters."],
      [{ ends_on: "2024-02-29" }, "A chapter cannot end before it starts."],
    ] as const) {
      const response = await api.post("/api/chapters", { ...good, ...change });
      expect([change, response.status, response.json]).toEqual([change, 422, { error: "invalid", message }]);
    }
    expect((await api.get("/api/chapters")).json.chapters).toEqual([]);
  });

  test("a change touches only what it names, and is held to the days that result", async () => {
    const { id } = await chapter("Haifa", "2024-03-01", "2025-02-28");
    await api.patch(`/api/chapters/${id}`, { note: "By the sea" });
    const renamed = await api.patch(`/api/chapters/${id}`, { title: "Haifa years" });
    expect([renamed.status, renamed.json.chapter]).toMatchObject([200, { title: "Haifa years", note: "By the sea", starts_on: "2024-03-01", ends_on: "2025-02-28" }]);

    for (const change of [{ starts_on: "2025-03-01" }, { ends_on: "2024-02-29" }]) {
      const refused = await api.patch(`/api/chapters/${id}`, change);
      expect([refused.status, refused.json.message]).toEqual([422, "A chapter cannot end before it starts."]);
    }
    expect((await api.patch(`/api/chapters/${id}`, { starts_on: "2025-03-01", ends_on: null, note: null })).json.chapter).toMatchObject({ starts_on: "2025-03-01", ends_on: null, note: null });
    expect((await api.patch(`/api/chapters/${id}`, {})).json.chapter).toMatchObject({ title: "Haifa years", starts_on: "2025-03-01" });
  });

  test("archived ones leave the list for their own, and can be brought back", async () => {
    const { id } = await chapter("Haifa", "2024-03-01");
    await chapter("Now", "2026-01-01");
    for (let round = 0; round < 2; round += 1) expect((await api.post(`/api/chapters/${id}/archive`)).json.chapter).toMatchObject({ id, archived: true });
    expect((await api.get("/api/chapters")).json).toMatchObject({ chapters: [{ title: "Now" }], archived_count: 1 });
    expect((await api.get("/api/chapters?archived=1")).json).toMatchObject({ chapters: [{ title: "Haifa", archived: true }], archived_count: 1 });
    expect((await api.get(`/api/chapters/${id}`)).status).toBe(200);
    expect((await api.post(`/api/chapters/${id}/unarchive`)).json.chapter.archived).toBe(false);
    expect((await api.get("/api/chapters")).json.archived_count).toBe(0);
  });
});

describe("the list", () => {
  test("latest start first, overlapping or not, with the owner's today", async () => {
    await chapter("First", "2020-01-01", "2022-01-01");
    await chapter("Third", "2026-01-01");
    await chapter("Second", "2021-01-01", "2021-06-01");
    const list = (await api.get("/api/chapters")).json;
    expect([list.today, titles(list), list.archived_count]).toEqual(["2026-11-28", ["Third", "Second", "First"], 0]);
  });

  test("entries are counted from the first day to the last, unarchived, and never past today", async () => {
    for (const day of ["2024-02-29", "2024-03-01", "2024-03-31", "2024-04-01", "2026-11-28", "2026-11-29"]) await passage("Something", day);
    await archive((await passage("Put away", "2024-03-15")).entry);
    await chapter("March", "2024-03-01", "2024-03-31");
    await chapter("Since", "2024-04-01");
    await chapter("Past today", "2024-04-01", "2030-01-01");
    await chapter("To come", "2026-11-29");
    const { chapters } = (await api.get("/api/chapters")).json;
    expect(Object.fromEntries(chapters.map((one: any) => [one.title, one.entries]))).toEqual({ March: 2, Since: 2, "Past today": 2, "To come": 0 });
  });

  test("today is the owner's own", async () => {
    await api.patch("/api/account", { time_zone: "Asia/Jerusalem" });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-28T22:30:00Z") });
    await passage("After midnight at home", "2026-11-29");
    await chapter("Now", "2026-11-01");
    expect((await api.get("/api/chapters")).json).toMatchObject({ today: "2026-11-29", chapters: [{ entries: 1 }] });
  });
});

describe("one chapter", () => {
  const detail = async (id: number) => (await api.get(`/api/chapters/${id}`)).json;

  test("different days and current words, an addition adding no entry", async () => {
    const { entry, moment } = await passage("one two three", "2024-03-02");
    const added = await addAsset(entry, { kind: "text", body: "four  five", role: "addition", position: 1 });
    await db().insertInto("transcripts").values({ entry_id: entry.id, asset_id: added.id, version: 1, source: "typed", text: "four  five" }).execute();
    await db().updateTable("transcripts").set({ current: false }).where("id", "=", moment.transcript_id).execute();
    await db().insertInto("transcripts").values({ entry_id: entry.id, asset_id: moment.asset_id, version: 2, source: "user", text: "one" }).execute();
    await passage("six", "2024-03-02");
    await textEntry("not read yet", "2024-03-05");
    await passage("outside it", "2024-04-01");
    const { id } = await chapter("March", "2024-03-01", "2024-03-31");
    expect(await detail(id)).toEqual({ chapter: expect.objectContaining({ id, entries: 3 }), days: 2, words: 4, mentioned: [] });
  });

  test("an empty one has none of anything", async () => {
    const { id } = await chapter("Quiet", "2024-03-01", "2024-03-31");
    expect(await detail(id)).toMatchObject({ chapter: { entries: 0 }, days: 0, words: 0, mentioned: [] });
  });

  test("who and what came up in the most entries, not the most often, and only what stands", async () => {
    const dana = await entity("person", "Dana");
    const haifa = await entity("place", "Haifa");
    const first = await passage("Dana in Haifa", "2024-03-01");
    const second = await passage("Haifa again", "2024-03-02");
    for (let again = 0; again < 3; again += 1) await mention(dana, first);
    await mention(haifa, first);
    await mention(haifa, second);

    const merged = await entity("person", "Dan");
    await mention(merged, first);
    await db().updateTable("entities").set({ merged_into_id: dana.id }).where("id", "=", merged.id).execute();
    const away = await entity("project", "Old");
    await mention(away, first);
    await db().updateTable("entities").set({ archived_at: new Date() }).where("id", "=", away.id).execute();
    const elsewhere = await entity("person", "Elsewhere");
    await mention(elsewhere, await passage("Elsewhere", "2024-04-01"));
    const gone = await passage("Archived entry", "2024-03-03");
    await mention(elsewhere, gone);
    await archive(gone.entry);
    const replaced = await passage("Replaced moment", "2024-03-03");
    await mention(elsewhere, replaced);
    await db().updateTable("moments").set({ active: false }).where("id", "=", replaced.moment.id).execute();
    const taken = await mention(elsewhere, second);
    await db().updateTable("mentions").set({ active: false }).where("id", "=", taken.id).execute();

    const { id } = await chapter("March", "2024-03-01", "2024-03-31");
    expect((await detail(id)).mentioned).toEqual([
      { id: haifa.id, kind: "place", name: "Haifa", entries: 2 },
      { id: dana.id, kind: "person", name: "Dana", entries: 1 },
    ]);
  });

  test("no more than twelve are named", async () => {
    const at = await passage("Everyone", "2024-03-01");
    for (let one = 0; one < 13; one += 1) await mention(await entity("person", `Person ${one}`), at);
    const { id } = await chapter("March", "2024-03-01", "2024-03-31");
    expect((await detail(id)).mentioned).toHaveLength(12);
  });
});

describe("its entries", () => {
  test("oldest first, thirty at a time, none twice and none missed on a crowded day", async () => {
    const ids: number[] = [];
    await passage("Before", "2024-02-29");
    for (let one = 0; one < 31; one += 1) ids.push((await passage(`Entry ${one}`, "2024-03-02")).entry.id);
    ids.unshift((await passage("Written later, about the first", "2024-03-01")).entry.id);
    await archive((await passage("Put away", "2024-03-02")).entry);
    await passage("After", "2024-04-01");
    const { id } = await chapter("March", "2024-03-01", "2024-03-31");

    const one = (await api.get(`/api/chapters/${id}/entries`)).json;
    expect([one.entries.length, typeof one.next_cursor]).toEqual([30, "string"]);
    const two = (await api.get(`/api/chapters/${id}/entries?cursor=${encodeURIComponent(one.next_cursor)}`)).json;
    expect(two.next_cursor).toBeNull();
    expect([...one.entries, ...two.entries].map((entry: any) => entry.id)).toEqual(ids);
    expect(one.entries[0]).toEqual((await api.get("/api/entries?on=2024-03-01")).json.entries[0]);
  });

  test("a chapter still going on stops at today", async () => {
    const now = (await passage("Today", "2026-11-28")).entry.id;
    await passage("Tomorrow", "2026-11-29");
    const { id } = await chapter("Now", "2026-11-01");
    const page = (await api.get(`/api/chapters/${id}/entries`)).json;
    expect([page.entries.map((entry: any) => entry.id), page.next_cursor]).toEqual([[now], null]);
  });

  test("a cursor that is not one is refused", async () => {
    const { id } = await chapter("Now", "2026-11-01");
    for (const bad of ["x", "2026-02-31_1", "2026-11-01_", "2026-11-01_x", "2026-11-01_1.5", "2026-11-01_99999999999999999999", "2026-11-01_1_2"]) {
      expect([bad, (await api.get(`/api/chapters/${id}/entries?cursor=${bad}`)).status]).toEqual([bad, 422]);
    }
  });
});

test("one that does not exist is a 404 everywhere", async () => {
  for (const id of ["999", "abc", "99999999999999999999"]) {
    const answers = [
      await api.get(`/api/chapters/${id}`),
      await api.get(`/api/chapters/${id}/entries`),
      await api.patch(`/api/chapters/${id}`, { title: "Other" }),
      await api.post(`/api/chapters/${id}/archive`),
      await api.post(`/api/chapters/${id}/unarchive`),
    ];
    expect([id, answers.map((answer) => answer.status)]).toEqual([id, [404, 404, 404, 404, 404]]);
  }
});

test("signed out, none of it can be read or changed", async () => {
  const { id } = await chapter("Private", "2026-01-01");
  const stranger = await client();
  for (const url of ["/api/chapters", `/api/chapters/${id}`, `/api/chapters/${id}/entries`]) expect([url, (await stranger.get(url)).status]).toEqual([url, 401]);
  expect((await stranger.post("/api/chapters", { title: "Theirs", starts_on: "2026-01-01" })).status).not.toBe(201);
  expect(titles((await api.get("/api/chapters")).json)).toEqual(["Private"]);
});

test("a character the database cannot keep is refused with the field's own sentence", async () => {
  const { id } = await chapter("Haifa", "2024-03-01");
  const good = { title: "Haifa", starts_on: "2024-03-01" };
  const sentences = { title: "Give the chapter a title of up to 200 letters.", note: "Keep the note under 10,000 letters.", client_uid: "The id of this save has to be plain text, at most 200 characters." };
  for (const [field, message] of Object.entries(sentences)) {
    const made = await api.post("/api/chapters", { ...good, [field]: "a\u0000b" });
    expect([field, made.status, made.json]).toEqual([field, 422, { error: "invalid", message }]);
    if (field === "client_uid") continue;
    const changed = await api.patch(`/api/chapters/${id}`, { [field]: "a\u0000b" });
    expect([field, changed.status, changed.json]).toEqual([field, 422, { error: "invalid", message }]);
  }
});
