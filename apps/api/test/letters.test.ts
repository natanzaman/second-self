import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "../src/db";
import { Client, client, createOwner } from "./support/helpers";

const SECRET = "The blue door was never locked.";
let api: Client;

beforeEach(async () => {
  api = await client();
  await api.signIn(await createOwner());
});

afterEach(() => {
  vi.useRealTimers();
});

/** An instant, by default noon in UTC on that day, which is also the owner's time zone unless a test changes it. */
function itIs(day: string, time = "12:00:00"): void {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${day}T${time}Z`) });
}

const write = (values: Record<string, unknown> = {}) => api.post("/api/letters", { body: SECRET, open_on: "2027-03-03", ...values });
const list = async () => (await api.get("/api/letters")).json;
const open = (id: number | string) => api.post(`/api/letters/${id}/open`);
const ids = (letters: any[]) => letters.map((letter) => letter.id);

/** A letter as it is stored, on any day. */
async function stored(sealed_on: string, open_on: string, opened_at: Date | null = null): Promise<number> {
  return (await db().insertInto("letters").values({ body: SECRET, sealed_on, open_on, opened_at }).returning("id").executeTakeFirstOrThrow()).id;
}

describe("writing one", () => {
  test("it is sealed on the owner's day, and its text does not come back", async () => {
    await api.patch("/api/account", { time_zone: "Asia/Jerusalem" });
    itIs("2026-12-23", "22:30:00");
    const response = await write({ body: `  ${SECRET}\n` });
    expect(response.status).toBe(201);
    expect(response.json).toEqual({ letter: { id: expect.any(Number), sealed_on: "2026-12-24", open_on: "2027-03-03", opened_at: null, body: null } });
    expect((await db().selectFrom("letters").select("body").executeTakeFirstOrThrow()).body).toBe(SECRET);
  });

  test("the day must be after today and within fifty years", async () => {
    itIs("2026-12-24");
    for (const bad of ["2026-12-24", "2026-12-23", "2076-12-25", "2027-02-30", "soon", "", null, undefined, 20270303]) {
      const response = await write({ open_on: bad });
      expect([bad, response.status, response.json.error]).toEqual([bad, 422, "invalid"]);
      expect(response.json.message).toMatch(/\bday\b/);
    }
    expect(await db().selectFrom("letters").select("id").execute()).toEqual([]);
    expect((await write({ open_on: "2026-12-25" })).status).toBe(201);
    expect((await write({ open_on: "2076-12-24" })).status).toBe(201);
  });

  test("an empty, oversized or unkeepable text is refused in a plain sentence without repeating it", async () => {
    itIs("2026-12-24");
    for (const bad of ["", " \n ", undefined, 7, `${SECRET}${"x".repeat(100_000)}`, `${SECRET}\u0000`]) {
      const response = await write({ body: bad });
      expect([response.status, response.json.error]).toEqual([422, "invalid"]);
      expect(response.json.message).toMatch(/letter/i);
      expect(JSON.stringify(response.json)).not.toContain("blue door");
    }
  });

  test("a repeated save makes one letter, even once its day has come", async () => {
    itIs("2026-12-24");
    const first = await write({ client_uid: "one", open_on: "2026-12-25" });
    expect(first.status).toBe(201);
    itIs("2026-12-25");
    const again = await write({ client_uid: "one", open_on: "2026-12-25" });
    expect([again.status, again.json]).toEqual([200, first.json]);

    const raced = await Promise.all([1, 2, 3, 4].map(() => write({ client_uid: "two" })));
    expect(raced.map((response) => response.status).sort()).toEqual([200, 200, 200, 201]);
    expect(new Set(raced.map((response) => response.json.letter.id)).size).toBe(1);
    expect(await db().selectFrom("letters").select("id").execute()).toHaveLength(2);
  });
});

describe("the list", () => {
  test("ready, sealed and opened, each in its order, with text for the opened alone", async () => {
    itIs("2026-12-24");
    expect(await list()).toEqual({ today: "2026-12-24", ready: [], sealed: [], opened: [] });

    const today = await stored("2026-01-01", "2026-12-24");
    const waiting = await stored("2026-01-01", "2026-06-01");
    const later = await stored("2026-01-01", "2030-01-01");
    const tomorrow = await stored("2026-01-01", "2026-12-25");
    const older = await stored("2025-01-01", "2026-02-01", new Date("2026-02-01T08:00:00Z"));
    const newer = await stored("2025-01-01", "2025-06-01", new Date("2026-03-01T08:00:00Z"));

    const found = await list();
    expect([ids(found.ready), ids(found.sealed), ids(found.opened)]).toEqual([[waiting, today], [tomorrow, later], [newer, older]]);
    expect([...found.ready, ...found.sealed].map((letter: any) => letter.body)).toEqual([null, null, null, null]);
    expect(found.opened[0]).toEqual({ id: newer, sealed_on: "2025-01-01", open_on: "2025-06-01", opened_at: "2026-03-01T08:00:00.000Z", body: SECRET });
  });

  test("a letter is ready when its day starts where the owner is", async () => {
    await api.patch("/api/account", { time_zone: "Asia/Jerusalem" });
    const id = await stored("2026-01-01", "2026-12-25");
    itIs("2026-12-24", "21:59:00");
    expect(ids((await list()).sealed)).toEqual([id]);
    expect((await open(id)).status).toBe(409);
    itIs("2026-12-24", "22:01:00");
    expect(ids((await list()).ready)).toEqual([id]);
    expect((await open(id)).status).toBe(200);
  });
});

describe("opening one", () => {
  test("before its day it stays sealed and says nothing of what is in it", async () => {
    itIs("2026-12-24");
    const id = await stored("2026-01-01", "2026-12-25");
    const response = await open(id);
    expect([response.status, response.json.error]).toEqual([409, "sealed"]);
    expect(JSON.stringify(response.json)).not.toContain("blue door");
    expect((await list()).sealed[0]).toMatchObject({ id, opened_at: null, body: null });
  });

  test("the first time is kept, however often it is opened", async () => {
    itIs("2026-12-24");
    const id = await stored("2026-01-01", "2026-12-24");
    const first = await open(id);
    expect(first.json).toEqual({ letter: { id, sealed_on: "2026-01-01", open_on: "2026-12-24", opened_at: "2026-12-24T12:00:00.000Z", body: SECRET } });
    itIs("2027-01-01");
    expect((await open(id)).json).toEqual(first.json);
    expect((await list()).opened).toEqual([first.json.letter]);
  });

  test("opened from two places at once, both see the same opening", async () => {
    const id = await stored("2026-01-01", "2026-01-02");
    const both = await Promise.all([1, 2, 3, 4, 5].map(() => open(id)));
    expect(both.map((response) => response.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(both.map((response) => JSON.stringify(response.json))).size).toBe(1);
  });

  test("one that does not exist is a 404", async () => {
    for (const id of ["999", "abc", "99999999999999999999"]) expect((await open(id)).status).toBe(404);
  });
});

test("signed out, letters can be neither read, written nor opened", async () => {
  const id = await stored("2026-01-01", "2026-01-02");
  const stranger = await client();
  expect((await stranger.get("/api/letters")).status).toBe(401);
  expect((await stranger.post("/api/letters", { body: SECRET, open_on: "2030-01-01" })).status).toBe(401);
  expect((await stranger.post(`/api/letters/${id}/open`)).status).toBe(401);
  expect((await db().selectFrom("letters").select("opened_at").executeTakeFirstOrThrow()).opened_at).toBeNull();
});

test("an id with a character the database cannot keep is refused in a sentence", async () => {
  itIs("2026-12-24");
  const response = await write({ client_uid: "a\u0000b" });
  expect([response.status, response.json]).toEqual([422, { error: "invalid", message: "The id of this save has to be plain text, at most 200 characters." }]);
});
