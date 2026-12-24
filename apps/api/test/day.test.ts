import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "../src/db";
import { closeFromJournal } from "../src/domain/actions";
import { dayRange, isDate, isTimeZone, localParts, zonedToUtc } from "../src/domain/time";
import { Client, client, createOwner } from "./support/helpers";
import { item, passage, reloadReminder, reloadTask, resetPhase2, rows, suggestion } from "./support/phase2";

const FUTURE = "2031-03-04T09:00:00+02:00";

describe("days and clock times in your own zone", () => {
  test("an instant falls on the right local day, and a local time names the right instant", () => {
    expect(localParts(new Date("2026-11-28T22:30:00Z"), "Asia/Jerusalem")).toEqual({ date: "2026-11-29", time: "00:30" });
    expect(localParts(new Date("2026-11-28T22:30:00Z"), "America/Los_Angeles")).toEqual({ date: "2026-11-28", time: "14:30" });
    expect(zonedToUtc("2026-11-29", "09:00", "Asia/Jerusalem").toISOString()).toBe("2026-11-29T07:00:00.000Z");
    expect(zonedToUtc("2026-07-01", "09:00", "Asia/Jerusalem").toISOString()).toBe("2026-07-01T06:00:00.000Z");
    expect(zonedToUtc("2026-11-29", "09:00", "UTC").toISOString()).toBe("2026-11-29T09:00:00.000Z");
  });

  test("a day that loses or gains an hour still starts and ends at local midnight", () => {
    // The clocks go forward in London on 29 March 2026: a 23-hour day.
    const spring = dayRange("2026-03-29", "Europe/London");
    expect([spring.start.toISOString(), spring.end.toISOString()]).toEqual(["2026-03-29T00:00:00.000Z", "2026-03-29T23:00:00.000Z"]);
    // And back in New York on 1 November 2026: a 25-hour day.
    const autumn = dayRange("2026-11-01", "America/New_York");
    expect((autumn.end.getTime() - autumn.start.getTime()) / 3_600_000).toBe(25);
    expect(zonedToUtc("2026-03-08", "09:00", "America/New_York").toISOString()).toBe("2026-03-08T13:00:00.000Z");
  });

  test("a time the clocks skip in spring moves forward past the gap, never back", () => {
    expect(zonedToUtc("2026-03-08", "02:30", "America/New_York").toISOString()).toBe("2026-03-08T07:30:00.000Z"); // 03:30 EDT
    expect(zonedToUtc("2026-03-29", "02:30", "Europe/Berlin").toISOString()).toBe("2026-03-29T01:30:00.000Z"); // 03:30 CEST
    // Santiago skips midnight itself: the day starts at 01:00, not at 23:00 the day before.
    expect(localParts(dayRange("2026-09-06", "America/Santiago").start, "America/Santiago")).toEqual({ date: "2026-09-06", time: "01:00" });
  });

  test("dates and zones are checked for being real", () => {
    expect([isDate("2026-11-30"), isDate("2026-02-30"), isDate("2026-13-01"), isDate("30/11/2026"), isDate(null)]).toEqual([true, false, false, false, false]);
    expect([isTimeZone("Asia/Jerusalem"), isTimeZone("UTC"), isTimeZone("Mars/Olympus_Mons"), isTimeZone("")]).toEqual([true, true, false, false]);
  });
});

describe("tasks, the schedule and reminders", () => {
  let api: Client;

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    await api.signIn(await createOwner());
  });

  test("a task you make yourself: created, changed, done, reopened, dropped, never deleted", async () => {
    const created = await api.post("/api/tasks", { title: "  Buy a new kettle ", due_on: "2026-12-02" });
    expect(created.status).toBe(201);
    expect(created.json.task).toMatchObject({ title: "Buy a new kettle", notes: null, due_on: "2026-12-02", status: "open", suggestion_id: null, quote: null, done_moment: null });
    const id = created.json.task.id;

    const changed = await api.patch(`/api/tasks/${id}`, { title: "Buy a kettle", notes: "The glass one", due_on: null });
    expect(changed.json.task).toMatchObject({ title: "Buy a kettle", notes: "The glass one", due_on: null, status: "open" });

    const done = await api.patch(`/api/tasks/${id}`, { status: "done" });
    expect(done.json.task).toMatchObject({ status: "done", done_source: "you", done_moment: null });
    expect(Date.parse(done.json.task.done_at)).toBeGreaterThan(Date.now() - 5000);
    expect((await api.get("/api/tasks")).json.tasks).toEqual([]);
    expect((await api.get("/api/tasks?status=done")).json.tasks.map((task: any) => task.id)).toEqual([id]);

    const reopened = await api.patch(`/api/tasks/${id}`, { status: "open" });
    expect(reopened.json.task).toMatchObject({ status: "open", done_at: null, done_source: null });

    const dropped = await api.patch(`/api/tasks/${id}`, { status: "dropped" });
    expect(dropped.json.task.status).toBe("dropped");
    expect(await rows("tasks")).toBe(1);
    expect((await api.get("/api/tasks?status=all")).json.tasks).toHaveLength(1);

    const blank = await api.post("/api/tasks", { title: "   " });
    expect([blank.status, blank.json.message]).toEqual([422, "Give the task a title."]);
    expect((await api.post("/api/tasks", {})).json.message).toBe("Give it a title.");
    const badDate = await api.post("/api/tasks", { title: "X", due_on: "2026-02-30" });
    expect([badDate.status, badDate.json.message]).toEqual([422, "The due date is not a real date."]);
    expect((await api.post("/api/tasks", { title: "X", due_on: "next week" })).json.message).toBe("Write the due date as a day, like 2026-11-30.");
    expect((await api.patch(`/api/tasks/${id}`, { status: "finished" })).json.message).toBe("That status is not one of the choices.");
    expect((await api.patch("/api/tasks/9999", { title: "X" })).status).toBe(404);
    expect((await api.get("/api/tasks?status=sideways")).status).toBe(422);
  });

  test("open tasks come due first, then newest", async () => {
    for (const [title, due] of [["No date, older", null], ["Due later", "2026-12-20"], ["Due sooner", "2026-12-01"], ["No date, newer", null]] as const) {
      await api.post("/api/tasks", { title, due_on: due });
    }
    expect((await api.get("/api/tasks")).json.tasks.map((task: any) => task.title)).toEqual(["Due sooner", "Due later", "No date, newer", "No date, older"]);
  });

  test("the evening match is undone by reopening: every trace of how it was done is cleared", async () => {
    const evening = await passage("Finally emailed the landlord about the heating.", "2026-11-27");
    const created = (await api.post("/api/tasks", { title: "Email the landlord" })).json.task;
    // As the pipeline's evening match writes it.
    await db().updateTable("tasks").set({ status: "done", done_at: new Date(), done_source: "journal", done_moment_id: evening.moment.id }).where("id", "=", created.id).execute();

    const shown = (await api.get("/api/tasks?status=done")).json.tasks[0];
    expect(shown).toMatchObject({
      status: "done",
      done_source: "journal",
      done_moment: { moment_id: evening.moment.id, entry_id: evening.entry.id, quote: "Finally emailed the landlord about the heating." },
    });

    const undone = await api.patch(`/api/tasks/${created.id}`, { status: "open" });
    expect(undone.json.task).toMatchObject({ status: "open", done_at: null, done_source: null, done_moment: null });
    expect((await reloadTask(created.id)).done_moment_id).toBeNull();
  });

  test("schedule items: made, moved, done and skipped, listed in day and time order", async () => {
    const evening = await api.post("/api/events", { title: "Dinner with Dana", date: "2026-12-01", part_of_day: "evening" });
    expect(evening.status).toBe(201);
    expect(evening.json.event).toMatchObject({ title: "Dinner with Dana", date: "2026-12-01", start_time: null, end_time: null, part_of_day: "evening", status: "planned", done_source: null, suggestion_id: null, quote: null });
    await api.post("/api/events", { title: "Dentist", date: "2026-12-01", start_time: "10:30", end_time: "11:15" });
    await api.post("/api/events", { title: "Run", date: "2026-12-01", part_of_day: "morning" });
    await api.post("/api/events", { title: "Whenever", date: "2026-12-01" });
    await api.post("/api/events", { title: "Day before", date: "2026-11-30", start_time: "23:00" });
    // A time makes the part of the day redundant.
    const both = await api.post("/api/events", { title: "Standup", date: "2026-12-02", start_time: "09:00", part_of_day: "evening" });
    expect(both.json.event.part_of_day).toBeNull();

    const listed = await api.get("/api/events?from=2026-11-30&to=2026-12-01");
    expect(listed.json.events.map((event: any) => event.title)).toEqual(["Day before", "Run", "Dentist", "Dinner with Dana", "Whenever"]);
    expect((await api.get("/api/events?to=2026-11-30")).json.events.map((event: any) => event.title)).toEqual(["Day before"]);
    expect((await api.get("/api/events?from=1 December")).json.message).toBe("The first day is not a date. Write it like 2026-11-30.");

    const id = evening.json.event.id;
    const moved = await api.patch(`/api/events/${id}`, { date: "2026-12-03", start_time: "19:30" });
    expect(moved.json.event).toMatchObject({ date: "2026-12-03", start_time: "19:30", part_of_day: null });
    const done = await api.patch(`/api/events/${id}`, { status: "done" });
    expect(done.json.event).toMatchObject({ status: "done", done_source: "you" });
    expect((await api.patch(`/api/events/${id}`, { status: "planned" })).json.event).toMatchObject({ status: "planned", done_source: null });
    expect((await api.patch(`/api/events/${id}`, { status: "skipped" })).json.event.status).toBe("skipped");
    expect(await rows("events")).toBe(6);

    expect((await api.post("/api/events", { title: "X" })).json.message).toBe("Write the day like 2026-11-30.");
    expect((await api.post("/api/events", { title: "X", date: "2026-02-31" })).json.message).toBe("Pick a real day for it.");
    expect((await api.post("/api/events", { title: "X", date: "2026-12-01", start_time: "9am" })).json.message).toBe("Write times like 09:30.");
    expect((await api.post("/api/events", { title: "X", date: "2026-12-01", start_time: "10:00", end_time: "09:00" })).json.message).toBe("The end time is not after the start time.");
    expect((await api.post("/api/events", { title: "X", date: "2026-12-01", end_time: "09:00" })).json.message).toBe("Give a start time as well as an end time.");
    expect((await api.post("/api/events", { title: "X", date: "2026-12-01", part_of_day: "dusk" })).json.message).toBe("Choose morning, afternoon or evening.");
    expect((await api.patch("/api/events/9999", { title: "X" })).status).toBe(404);
  });

  test("with no range, the schedule starts from today in your own time zone", async () => {
    await api.patch("/api/account", { time_zone: "Asia/Jerusalem" });
    await api.post("/api/events", { title: "Yesterday there", date: "2026-11-28" });
    await api.post("/api/events", { title: "Today there", date: "2026-11-29" });

    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-28T22:30:00Z") }); // half past midnight on the 29th in Jerusalem
    try {
      expect((await api.get("/api/events")).json.events.map((event: any) => event.title)).toEqual(["Today there"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a reminder you set yourself: made, moved, cancelled, brought back", async () => {
    const task = (await api.post("/api/tasks", { title: "Send the form" })).json.task;
    const created = await api.post("/api/reminders", { title: "Send the form", remind_at: FUTURE, task_id: task.id });
    expect(created.status).toBe(201);
    expect(created.json.reminder).toMatchObject({ title: "Send the form", status: "scheduled", sent_count: 0, task_id: task.id, event_id: null, suggestion_id: null, quote: null });
    const id = created.json.reminder.id;

    const moved = await api.patch(`/api/reminders/${id}`, { remind_at: "2031-03-05T08:00:00Z", title: "Send the tax form" });
    expect(moved.json.reminder).toMatchObject({ title: "Send the tax form", remind_at: "2031-03-05T08:00:00.000Z", status: "scheduled" });

    expect((await api.patch(`/api/reminders/${id}`, { status: "cancelled" })).json.reminder.status).toBe("cancelled");
    expect((await api.get("/api/reminders")).json.reminders).toEqual([]);
    expect((await api.get("/api/reminders?status=cancelled")).json.reminders).toHaveLength(1);
    expect((await api.patch(`/api/reminders/${id}`, { status: "scheduled" })).json.reminder.status).toBe("scheduled");
    expect((await api.get("/api/reminders")).json.reminders.map((reminder: any) => reminder.id)).toEqual([id]);

    // Not gone off yet, so there is nothing to answer.
    const early = await api.post(`/api/reminders/${id}/acknowledge`);
    expect([early.status, early.json.error, early.json.message]).toEqual([409, "conflict", "This reminder has not gone off yet. Cancel it if you no longer want it."]);

    expect((await api.post("/api/reminders", { title: "X" })).json.message).toBe("Give the reminder a date and time.");
    expect((await api.post("/api/reminders", { title: "X", remind_at: "2020-01-01T00:00:00Z" })).json.message).toBe("That time has already passed. Pick a later one.");
    expect((await api.post("/api/reminders", { title: "X", remind_at: FUTURE, task_id: 9999 })).json.message).toBe("That task does not exist.");
    expect((await api.post("/api/reminders", { title: "X", remind_at: FUTURE, event_id: 9999 })).json.message).toBe("That schedule item does not exist.");
    expect((await api.patch(`/api/reminders/${id}`, { status: "sent" })).json.message).toBe("That status is not one of the choices.");
    expect((await api.patch("/api/reminders/9999", { title: "X" })).status).toBe(404);
    expect((await api.post("/api/reminders/9999/acknowledge")).status).toBe(404);
    expect((await api.get("/api/reminders?status=loud")).status).toBe(422);
  });

  test("finishing or dropping a task settles the reminders about it", async () => {
    const finished = (await api.post("/api/tasks", { title: "Finish me" })).json.task;
    const dropped = (await api.post("/api/tasks", { title: "Drop me" })).json.task;
    const first = (await api.post("/api/reminders", { title: "Finish me", remind_at: FUTURE, task_id: finished.id })).json.reminder;
    const second = (await api.post("/api/reminders", { title: "Drop me", remind_at: FUTURE, task_id: dropped.id })).json.reminder;
    const unrelated = (await api.post("/api/reminders", { title: "Something else", remind_at: FUTURE })).json.reminder;

    await api.patch(`/api/tasks/${finished.id}`, { status: "done" });
    await api.patch(`/api/tasks/${dropped.id}`, { status: "dropped" });
    expect((await reloadReminder(first.id)).status).toBe("acknowledged");
    expect((await reloadReminder(second.id)).status).toBe("cancelled");
    expect((await reloadReminder(unrelated.id)).status).toBe("scheduled");
  });

  test("a task or schedule item an entry closes stops its nudges, but a reminder still to come survives a wrong close", async () => {
    const at = await passage("Called the bank and went to the dentist.");
    const task = (await api.post("/api/tasks", { title: "Call the bank" })).json.task;
    const event = (await api.post("/api/events", { title: "Dentist", date: "2026-11-27" })).json.event;
    const first = (await api.post("/api/reminders", { title: "Call the bank", remind_at: FUTURE, task_id: task.id })).json.reminder;
    const second = (await api.post("/api/reminders", { title: "Dentist", remind_at: FUTURE, event_id: event.id })).json.reminder;

    await db().updateTable("reminders").set({ status: "sent" }).where("id", "=", first.id).execute();

    expect(await closeFromJournal("task", task.id, at.moment.id)).toBe(true);
    expect(await closeFromJournal("event", event.id, at.moment.id)).toBe(true);
    expect((await reloadReminder(first.id)).status).toBe("acknowledged");
    expect((await reloadReminder(second.id)).status).toBe("scheduled");
  });
});

describe("the day", () => {
  let api: Client;

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    await api.signIn(await createOwner());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("the client reports its time zone, and only a real one is taken", async () => {
    expect((await api.get("/api/session")).json.user.time_zone).toBe("UTC");

    const set = await api.patch("/api/account", { time_zone: "Asia/Jerusalem" });
    expect(set.status).toBe(200);
    expect(set.json).toMatchObject({ state: "signed_in", user: { email: "owner@example.com", time_zone: "Asia/Jerusalem" } });
    expect((await api.get("/api/session")).json.user.time_zone).toBe("Asia/Jerusalem");

    const unreal = await api.patch("/api/account", { time_zone: "Mars/Olympus_Mons" });
    expect([unreal.status, unreal.json.message]).toEqual([422, "That is not a time zone."]);
    expect((await api.patch("/api/account", {})).json.message).toBe("Nothing to change.");
    expect((await api.patch("/api/account", { time_zone: "" })).json.message).toBe("That is not a time zone.");
    expect((await api.get("/api/session")).json.user.time_zone).toBe("Asia/Jerusalem");
  });

  test("morning: the plan waits to be confirmed in one tap; afterwards it is the schedule", async () => {
    const plan = await passage("Today I'll run first thing, write until lunch and call the bank.", "2026-11-28");
    const other = await passage("Also need to pick up the parcel today.", "2026-11-28");
    const run = await suggestion("schedule_block", "Run", { at: plan, proposal: { date: "2026-11-28", part_of_day: "morning" } });
    const write = await suggestion("schedule_block", "Write", { at: plan, proposal: { date: "2026-11-28", start_time: "09:00", end_time: "12:30" } });
    const parcel = await suggestion("schedule_block", "Pick up the parcel", { at: other, proposal: { date: "2026-11-28", part_of_day: "afternoon" } });
    await suggestion("schedule_block", "Tomorrow's thing", { at: plan, proposal: { date: "2026-11-29" } });
    await suggestion("task", "Not a schedule block", { at: plan });

    const morning = await api.get("/api/today?date=2026-11-28");
    expect(morning.status).toBe(200);
    expect(morning.json.date).toBe("2026-11-28");
    expect(morning.json.plan.map((group: any) => [group.entry_id, group.suggestions.map((row: any) => row.title)])).toEqual([
      [plan.entry.id, ["Run", "Write"]],
      [other.entry.id, ["Pick up the parcel"]],
    ]);
    expect(morning.json.schedule).toEqual([]);
    expect(morning.json.inbox_count).toBe(5);

    // One tap on the plan from the morning entry.
    const confirmed = await api.post("/api/suggestions/accept", { ids: [run.id, write.id] });
    expect(confirmed.status).toBe(200);
    const after = (await api.get("/api/today?date=2026-11-28")).json;
    expect(after.plan.map((group: any) => group.entry_id)).toEqual([other.entry.id]);
    expect(after.schedule.map((event: any) => [event.title, event.status, event.quote])).toEqual([
      ["Run", "planned", plan.moment.text],
      ["Write", "planned", plan.moment.text],
    ]);
    expect(after.inbox_count).toBe(3);

    // A plan in an archived entry is not offered.
    await api.post(`/api/entries/${other.entry.id}/archive`);
    expect((await api.get("/api/today?date=2026-11-28")).json.plan).toEqual([]);
    expect(parcel.id).toBeGreaterThan(0);
  });

  test("during the day and in the evening: what is due, what is waiting, and what the journal says got done", async () => {
    await api.patch("/api/account", { time_zone: "Asia/Jerusalem" });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-28T10:00:00Z") }); // noon on the 28th in Jerusalem

    const overdue = (await api.post("/api/tasks", { title: "Overdue", due_on: "2026-11-20" })).json.task;
    const dueToday = (await api.post("/api/tasks", { title: "Due today", due_on: "2026-11-28" })).json.task;
    await api.post("/api/tasks", { title: "Due next week", due_on: "2026-12-05" });
    const undated = (await api.post("/api/tasks", { title: "Undated" })).json.task;
    const doneToday = (await api.post("/api/tasks", { title: "Done today" })).json.task;
    await api.patch(`/api/tasks/${doneToday.id}`, { status: "done" });
    const doneBefore = (await api.post("/api/tasks", { title: "Done last week" })).json.task;
    await db().updateTable("tasks").set({ status: "done", done_at: new Date("2026-11-21T10:00:00Z"), done_source: "you" }).where("id", "=", doneBefore.id).execute();
    (await api.post("/api/tasks", { title: "Dropped" })).json.task;
    await db().updateTable("tasks").set({ status: "dropped" }).where("title", "=", "Dropped").execute();

    await api.post("/api/events", { title: "Evening thing", date: "2026-11-28", part_of_day: "evening" });
    await api.post("/api/events", { title: "Morning thing", date: "2026-11-28", start_time: "08:15" });
    await api.post("/api/events", { title: "Another day", date: "2026-11-29" });

    await api.post("/api/reminders", { title: "This afternoon", remind_at: "2026-11-28T13:00:00Z" });
    await api.post("/api/reminders", { title: "Tomorrow", remind_at: "2026-11-29T13:00:00Z" });
    const cancelled = (await api.post("/api/reminders", { title: "Cancelled today", remind_at: "2026-11-28T14:00:00Z" })).json.reminder;
    await api.patch(`/api/reminders/${cancelled.id}`, { status: "cancelled" });
    // Went off two days ago and has had no answer.
    await db().insertInto("reminders").values({ title: "Still waiting", remind_at: new Date("2026-11-26T08:00:00Z"), status: "sent", sent_count: 2 }).execute();
    await db().insertInto("reminders").values({ title: "Answered days ago", remind_at: new Date("2026-11-26T08:00:00Z"), status: "acknowledged" }).execute();

    const evening = await passage("Emailed the landlord at last. Also fixed the bike.", "2026-11-28");
    await item("accomplishment", evening, "Emailed the landlord", "Emailed the landlord at last.");
    const stale = await item("accomplishment", evening, "An older reading");
    await db().updateTable("extracted_items").set({ active: false }).where("id", "=", stale.id).execute();
    await item("intention", evening, "Not an accomplishment");
    await item("accomplishment", await passage("Ran ten kilometres.", "2026-11-27"), "Ran ten kilometres");

    const day = await api.get("/api/today");
    expect(day.status).toBe(200);
    expect(day.json.date).toBe("2026-11-28");
    expect(day.json.schedule.map((event: any) => event.title)).toEqual(["Morning thing", "Evening thing"]);
    // Open and due or overdue, then open with no date, then done this day.
    expect(day.json.tasks.map((task: any) => task.title)).toEqual(["Overdue", "Due today", "Undated", "Done today"]);
    expect(day.json.reminders.map((reminder: any) => [reminder.title, reminder.status])).toEqual([
      ["Still waiting", "sent"],
      ["This afternoon", "scheduled"],
    ]);
    expect(day.json.accomplishments).toEqual([
      { id: expect.any(Number), kind: "accomplishment", text: "Emailed the landlord", quote: "Emailed the landlord at last.", moment_id: evening.moment.id, entry_id: evening.entry.id, occurred_on: "2026-11-28" },
    ]);
    expect(day.json.inbox_count).toBe(0);
    expect([overdue.id, dueToday.id, undated.id].every((id) => id > 0)).toBe(true);

    // Asked about another day by name.
    const tomorrow = (await api.get("/api/today?date=2026-11-29")).json;
    expect(tomorrow.schedule.map((event: any) => event.title)).toEqual(["Another day"]);
    expect(tomorrow.reminders.map((reminder: any) => reminder.title)).toEqual(["Still waiting", "Tomorrow"]);
    expect(tomorrow.accomplishments).toEqual([]);
    expect((await api.get("/api/today?date=tomorrow")).status).toBe(422);
  });

  test("late at night UTC is already tomorrow for an owner in Jerusalem", async () => {
    await api.patch("/api/account", { time_zone: "Asia/Jerusalem" });
    await api.post("/api/events", { title: "On the 28th", date: "2026-11-28" });
    await api.post("/api/events", { title: "On the 29th", date: "2026-11-29" });
    // 23:30 on the 28th in Jerusalem, and 00:30 on the 29th there: both the 28th in UTC.
    await db().insertInto("reminders").values({ title: "Before midnight there", remind_at: new Date("2026-11-28T21:30:00Z") }).execute();
    await db().insertInto("reminders").values({ title: "After midnight there", remind_at: new Date("2026-11-28T22:30:00Z") }).execute();
    const lateTask = (await api.post("/api/tasks", { title: "Finished after midnight there" })).json.task;
    await db().updateTable("tasks").set({ status: "done", done_at: new Date("2026-11-28T22:45:00Z"), done_source: "you" }).where("id", "=", lateTask.id).execute();

    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-28T22:50:00Z") });
    const there = (await api.get("/api/today")).json;
    expect(there.date).toBe("2026-11-29");
    expect(there.schedule.map((event: any) => event.title)).toEqual(["On the 29th"]);
    expect(there.reminders.map((reminder: any) => reminder.title)).toEqual(["After midnight there"]);
    expect(there.tasks.map((task: any) => task.title)).toEqual(["Finished after midnight there"]);

    const dayBefore = (await api.get("/api/today?date=2026-11-28")).json;
    expect(dayBefore.reminders.map((reminder: any) => reminder.title)).toEqual(["Before midnight there"]);
    expect(dayBefore.tasks).toEqual([]);

    // The same instant for an owner who never left UTC is still the 28th.
    await api.patch("/api/account", { time_zone: "UTC" });
    const utc = (await api.get("/api/today")).json;
    expect(utc.date).toBe("2026-11-28");
    expect(utc.reminders.map((reminder: any) => reminder.title)).toEqual(["Before midnight there", "After midnight there"]);
  });
});
