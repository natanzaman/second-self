import { createEntryRequest, createEventRequest, createTaskRequest, isCalendarDate, updateEntryRequest } from "@second-self/shared";
import { beforeEach, describe, expect, test } from "vitest";
import { db } from "../src/db";
import { Client, client, createOwner, textEntry } from "./support/helpers";

// A day that is written right but does not exist (2026-02-31) is refused with
// a plain sentence, everywhere a date comes in, rather than reaching Postgres.

const IMPOSSIBLE = ["2026-02-31", "2026-02-29", "2026-04-31", "2026-13-01", "2026-00-10", "2026-01-00"];

describe("the shared date schemas", () => {
  test("accept real calendar days and refuse impossible ones", () => {
    for (const day of ["2026-02-28", "2028-02-29", "2026-12-31", "2000-02-29"]) expect([day, isCalendarDate(day)]).toEqual([day, true]);
    for (const day of [...IMPOSSIBLE, "1900-02-29", "2026-2-03", "yesterday"]) expect([day, isCalendarDate(day)]).toEqual([day, false]);
    for (const day of IMPOSSIBLE) {
      expect(updateEntryRequest.safeParse({ occurred_on: day }).success).toBe(false);
      expect(createEntryRequest.safeParse({ occurred_on: day, inputs: [{ text: "x" }] }).success).toBe(false);
      expect(createTaskRequest.safeParse({ title: "x", due_on: day }).success).toBe(false);
      expect(createEventRequest.safeParse({ title: "x", date: day }).success).toBe(false);
    }
  });
});

describe("routes that take a date", () => {
  let api: Client;

  beforeEach(async () => {
    const owner = await createOwner();
    api = await client();
    await api.signIn(owner);
  });

  const refused = (response: { status: number; json: { error?: string; message?: string } }) => {
    expect(response.status).toBe(422);
    expect(response.json.message).toMatch(/^[A-Z].*\.$/);
  };

  test("entries: a new entry's day, a changed day, the timeline's day and its cursor", async () => {
    refused(await api.post("/api/entries", { occurred_on: "2026-02-31", inputs: [{ kind: "text", text: "Hello." }] }));
    const entry = await textEntry("Hello.");
    refused(await api.patch(`/api/entries/${entry.id}`, { occurred_on: "2026-02-31" }));
    expect((await db().selectFrom("entries").select("occurred_on").where("id", "=", entry.id).executeTakeFirstOrThrow()).occurred_on).toBe("2026-11-27");
    refused(await api.get("/api/entries?on=2026-02-31"));
    refused(await api.get("/api/entries?cursor=2026-02-31_5"));
    refused(await api.get(`/api/entries?cursor=2026-02-28_${"9".repeat(20)}`));
    expect((await api.patch(`/api/entries/${entry.id}`, { occurred_on: "2028-02-29" })).status).toBe(200);
  });

  test("tasks, schedule items and the day views", async () => {
    refused(await api.post("/api/tasks", { title: "Pay rent", due_on: "2026-02-31" }));
    const task = (await api.post("/api/tasks", { title: "Pay rent" })).json.task;
    refused(await api.patch(`/api/tasks/${task.id}`, { due_on: "2026-04-31" }));
    refused(await api.post("/api/events", { title: "Dentist", date: "2026-02-30" }));
    const event = (await api.post("/api/events", { title: "Dentist", date: "2026-03-02" })).json.event;
    refused(await api.patch(`/api/events/${event.id}`, { date: "2026-02-30" }));
    refused(await api.get("/api/events?from=2026-02-31"));
    refused(await api.get("/api/events?to=2026-02-31"));
    refused(await api.get("/api/today?date=2026-02-31"));
    refused(await api.post("/api/reminders", { title: "Call", remind_at: "2026-02-31T10:00:00Z" }));
  });

  test("search's from and to", async () => {
    refused(await api.get("/api/search?q=hello&from=2026-02-31"));
    refused(await api.get("/api/search?q=hello&to=2026-02-31"));
    expect((await api.get("/api/search?q=hello&from=2026-02-01&to=2026-02-28")).status).toBe(200);
  });

  test("an entity's mentions cursor", async () => {
    const entity = await db().insertInto("entities").values({ kind: "person", name: "Dana" }).returning("id").executeTakeFirstOrThrow();
    refused(await api.get(`/api/entities/${entity.id}/mentions?cursor=2026-02-31_5`));
  });
});
