import { createECDH, createPublicKey, createVerify, generateKeyPairSync, randomBytes } from "node:crypto";
import http from "node:http";
import http2 from "node:http2";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { generateVAPIDKeys } from "web-push";
import { config, loadConfig, resetConfig } from "../src/config";
import { db } from "../src/db";
import { REMINDERS_JOB, fireDueReminders } from "../src/domain/reminder-engine";
import { notify, setChannels, type Channel, type PushMessage } from "../src/notify";
import { forgetProviderToken } from "../src/notify/apns";
import { PgBossQueue } from "../src/pipeline/queue";
import { Client, client, createOwner, type Owner } from "./support/helpers";
import { passage, reloadEvent, reloadReminder, reloadSuggestion, reloadTask, resetPhase2, rows, suggestion } from "./support/phase2";

const ece = createRequire(import.meta.url)("http_ece") as { decrypt(body: Buffer, options: Record<string, unknown>): Buffer };

const T0 = new Date("2026-12-01T07:00:00Z");
const minutes = (count: number) => new Date(T0.getTime() + count * 60_000);

/** A channel that records what it was asked to send. */
function recorder(outcome: "sent" | "gone" | "failed" = "sent"): Channel & { messages: PushMessage[]; tokens: string[] } {
  const channel = {
    messages: [] as PushMessage[],
    tokens: [] as string[],
    configured: () => true,
    async send(pushToken: string, message: PushMessage) {
      channel.tokens.push(pushToken);
      channel.messages.push(message);
      return outcome;
    },
  };
  return channel;
}

const ENV_KEYS = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT", "APNS_KEY", "APNS_KEY_ID", "APNS_TEAM_ID", "APNS_BUNDLE_ID", "APNS_HOST", "APNS_ENVIRONMENT", "REMINDER_NUDGE_MINUTES", "REMINDER_MAX_NUDGES"];

function restoreEnvironment(): void {
  for (const key of ENV_KEYS) delete process.env[key];
  resetConfig();
  forgetProviderToken();
  setChannels(null);
}

async function reminder(title: string, at: Date, values: { task_id?: number; event_id?: number; suggestion_id?: number } = {}): Promise<number> {
  const row = await db().insertInto("reminders").values({ title, remind_at: at, ...values }).returning("id").executeTakeFirstOrThrow();
  return row.id;
}

describe("reminders that fire", () => {
  let api: Client;
  let phone: ReturnType<typeof recorder>;

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    const owner = await createOwner();
    await api.signIn(owner);
    phone = recorder();
    setChannels({ ios: phone });
    await db().insertInto("devices").values({ user_id: owner.user.id, platform: "ios", push_token: "a1b2c3d4e5f60718" }).execute();
  });

  afterEach(restoreEnvironment);

  test("a due reminder is sent once, on time, and nothing that is not due is touched", async () => {
    const due = await reminder("Call Dana", minutes(0));
    const later = await reminder("Later today", minutes(90));
    const cancelled = await reminder("Called off", minutes(-10));
    await db().updateTable("reminders").set({ status: "cancelled" }).where("id", "=", cancelled).execute();

    expect(await fireDueReminders(minutes(-1))).toEqual({ sent: 0, nudged: 0, converted: 0 });
    expect(phone.messages).toEqual([]);

    expect(await fireDueReminders(minutes(0))).toEqual({ sent: 1, nudged: 0, converted: 0 });
    // The push carries the reminder's id and its title, and nothing else.
    expect(phone.messages).toEqual([{ reminder_id: due, title: "Call Dana" }]);
    const sent = await reloadReminder(due);
    expect([sent.status, sent.sent_count, sent.last_sent_at?.toISOString(), sent.next_nudge_at?.toISOString()]).toEqual(["sent", 1, minutes(0).toISOString(), minutes(60).toISOString()]);
    expect((await reloadReminder(later)).status).toBe("scheduled");
    expect((await reloadReminder(cancelled)).status).toBe("cancelled");

    // The next tick, a minute later, finds nothing new.
    expect(await fireDueReminders(minutes(1))).toEqual({ sent: 0, nudged: 0, converted: 0 });
    expect(phone.messages).toHaveLength(1);

    // What the app shows: it is waiting for an answer.
    expect((await api.get("/api/reminders")).json.reminders.map((row: any) => [row.title, row.status, row.sent_count])).toEqual([
      ["Call Dana", "sent", 1],
      ["Later today", "scheduled", 0],
    ]);
  });

  test("unanswered, it nudges again; ignored several times in a row, it stops and becomes a check-in", async () => {
    const at = await passage("Remind me to send the form on Tuesday morning.", "2026-11-30");
    const source = await suggestion("reminder", "Send the form", { at, proposal: { remind_at: T0.toISOString() }, status: "accepted" });
    const id = await reminder("Send the form", T0, { suggestion_id: source.id });

    expect(await fireDueReminders(minutes(0))).toMatchObject({ sent: 1 });
    expect(await fireDueReminders(minutes(59))).toEqual({ sent: 0, nudged: 0, converted: 0 });
    expect(await fireDueReminders(minutes(60))).toEqual({ sent: 0, nudged: 1, converted: 0 });
    expect(await fireDueReminders(minutes(121))).toEqual({ sent: 0, nudged: 1, converted: 0 });
    expect(phone.messages).toHaveLength(3);
    expect((await reloadReminder(id)).sent_count).toBe(3);
    expect(await rows("suggestions")).toBe(1);

    // Three notifications with no answer: no fourth. A check-in takes its place in the inbox.
    expect(await fireDueReminders(minutes(182))).toEqual({ sent: 0, nudged: 0, converted: 1 });
    expect(phone.messages).toHaveLength(3);
    const converted = await reloadReminder(id);
    expect([converted.status, converted.next_nudge_at]).toEqual(["converted", null]);

    const inbox = (await api.get("/api/suggestions")).json;
    expect(inbox.pending_count).toBe(1);
    expect(inbox.suggestions[0]).toMatchObject({
      kind: "check_in",
      status: "pending",
      title: "Send the form",
      quote: null,
      rule_version: "reminders@1",
      // It keeps the trail back to where the reminder came from.
      entry_id: at.entry.id,
      moment_id: at.moment.id,
      proposal: {
        title: "Send the form",
        options: [
          { value: "done", label: "Done" },
          { value: "keep", label: "Still on, remind me tomorrow" },
          { value: "drop", label: "Let it go" },
        ],
      },
    });
    expect((await reloadSuggestion(inbox.suggestions[0].id)).reminder_id).toBe(id);

    // And it never fires again by itself.
    expect(await fireDueReminders(minutes(600))).toEqual({ sent: 0, nudged: 0, converted: 0 });
    expect(phone.messages).toHaveLength(3);
  });

  test("the delay and the count come from one place in the configuration", async () => {
    process.env.REMINDER_NUDGE_MINUTES = "10";
    process.env.REMINDER_MAX_NUDGES = "2";
    resetConfig();
    expect(config().reminders).toEqual({ nudgeAfterMinutes: 10, maxNudges: 2 });

    const id = await reminder("Stretch", T0);
    await fireDueReminders(minutes(0));
    expect((await reloadReminder(id)).next_nudge_at?.toISOString()).toBe(minutes(10).toISOString());
    expect(await fireDueReminders(minutes(10))).toMatchObject({ nudged: 1 });
    expect(await fireDueReminders(minutes(20))).toMatchObject({ converted: 1 });
    expect(phone.messages).toHaveLength(2);

    restoreEnvironment();
    expect(config().reminders).toEqual({ nudgeAfterMinutes: 60, maxNudges: 3 });
  });

  describe("the owner's own settings", () => {
    const settings = async () => (await api.get("/api/session")).json.user.reminders;

    test("the session says what is in effect and what the server's defaults are", async () => {
      expect(await settings()).toEqual({ nudge_minutes: 60, max_nudges: 3, nudge_minutes_default: 60, max_nudges_default: 3, nudge_minutes_set: false, max_nudges_set: false });
      process.env.REMINDER_NUDGE_MINUTES = "30";
      resetConfig();
      expect(await settings()).toEqual({ nudge_minutes: 30, max_nudges: 3, nudge_minutes_default: 30, max_nudges_default: 3, nudge_minutes_set: false, max_nudges_set: false });
    });

    test("set in the app, they decide the delay and the count; null goes back to the server's defaults", async () => {
      const set = await api.patch("/api/account", { reminder_nudge_minutes: 15, reminder_max_nudges: 2 });
      expect(set.status).toBe(200);
      expect(set.json.user.reminders).toEqual({ nudge_minutes: 15, max_nudges: 2, nudge_minutes_default: 60, max_nudges_default: 3, nudge_minutes_set: true, max_nudges_set: true });
      expect(set.json.user.time_zone).toBe("UTC"); // untouched when not sent
      const stored = await db().selectFrom("users").select(["reminder_nudge_minutes", "reminder_max_nudges"]).executeTakeFirstOrThrow();
      expect(stored).toEqual({ reminder_nudge_minutes: 15, reminder_max_nudges: 2 });
      // The app reports its time zone on its own; that leaves them alone.
      expect((await api.patch("/api/account", { time_zone: "Europe/Lisbon" })).json.user.reminders).toMatchObject({ nudge_minutes: 15, max_nudges: 2 });
      await api.patch("/api/account", { time_zone: "UTC" });

      const id = await reminder("Stretch", T0);
      await fireDueReminders(minutes(0));
      expect((await reloadReminder(id)).next_nudge_at?.toISOString()).toBe(minutes(15).toISOString());
      expect(await fireDueReminders(minutes(15))).toMatchObject({ nudged: 1 });
      expect(await fireDueReminders(minutes(30))).toMatchObject({ converted: 1 });
      expect(phone.messages).toHaveLength(2);

      // One at a time, and back to the default; the other stays.
      expect((await api.patch("/api/account", { reminder_nudge_minutes: null })).json.user.reminders).toMatchObject({ nudge_minutes: 60, max_nudges: 2 });
      process.env.REMINDER_NUDGE_MINUTES = "45";
      resetConfig();
      const next = await reminder("Drink water", minutes(100));
      await fireDueReminders(minutes(100));
      expect((await reloadReminder(next)).next_nudge_at?.toISOString()).toBe(minutes(145).toISOString());
      expect((await api.patch("/api/account", { reminder_max_nudges: null })).json.user.reminders).toEqual({ nudge_minutes: 45, max_nudges: 3, nudge_minutes_default: 45, max_nudges_default: 3, nudge_minutes_set: false, max_nudges_set: false });
    });

    test("a reminder already waiting keeps the time of its next nudge; the new count decides at that time, the new delay from then on", async () => {
      const waiting = await reminder("Call the bank", T0);
      const after = await reminder("Book the car in", minutes(30));
      await fireDueReminders(minutes(0)); // the first is sent, due to nudge at +60 under the old delay

      await api.patch("/api/account", { reminder_nudge_minutes: 15, reminder_max_nudges: 3 });
      expect(await fireDueReminders(minutes(15))).toEqual({ sent: 0, nudged: 0, converted: 0 });
      expect((await reloadReminder(waiting)).next_nudge_at?.toISOString()).toBe(minutes(60).toISOString());

      // One first sent after the change is scheduled with the new delay at once.
      expect(await fireDueReminders(minutes(30))).toEqual({ sent: 1, nudged: 0, converted: 0 });
      expect((await reloadReminder(after)).next_nudge_at?.toISOString()).toBe(minutes(45).toISOString());
      expect(await fireDueReminders(minutes(45))).toEqual({ sent: 0, nudged: 1, converted: 0 });
      expect((await reloadReminder(waiting)).next_nudge_at?.toISOString()).toBe(minutes(60).toISOString());

      // The one that was waiting nudges at its old time, and from then on uses the new delay.
      expect(await fireDueReminders(minutes(60))).toEqual({ sent: 0, nudged: 2, converted: 0 });
      expect((await reloadReminder(waiting)).next_nudge_at?.toISOString()).toBe(minutes(75).toISOString());
      expect([(await reloadReminder(waiting)).sent_count, (await reloadReminder(after)).sent_count]).toEqual([2, 3]);

      // Lowering the count below what was already sent: at its next nudge it becomes a check-in instead.
      await api.patch("/api/account", { reminder_max_nudges: 1 });
      expect(await fireDueReminders(minutes(75))).toEqual({ sent: 0, nudged: 0, converted: 2 });
      expect([(await reloadReminder(waiting)).status, (await reloadReminder(after)).status]).toEqual(["converted", "converted"]);
      expect(phone.messages).toHaveLength(5);
    });

    test("the session says which values are the owner's own, even one equal to the default", async () => {
      const set = (await api.patch("/api/account", { reminder_nudge_minutes: 60 })).json.user.reminders;
      expect(set).toEqual({ nudge_minutes: 60, max_nudges: 3, nudge_minutes_default: 60, max_nudges_default: 3, nudge_minutes_set: true, max_nudges_set: false });
      // So a later change of the server's default does not reach it.
      process.env.REMINDER_NUDGE_MINUTES = "30";
      process.env.REMINDER_MAX_NUDGES = "5";
      resetConfig();
      expect(await settings()).toEqual({ nudge_minutes: 60, max_nudges: 5, nudge_minutes_default: 30, max_nudges_default: 5, nudge_minutes_set: true, max_nudges_set: false });
      expect((await api.patch("/api/account", { reminder_nudge_minutes: null })).json.user.reminders).toMatchObject({ nudge_minutes: 30, nudge_minutes_set: false });
    });

    test("an empty request changes nothing and says so", async () => {
      const empty = await api.patch("/api/account", {});
      expect([empty.status, empty.json.message]).toEqual([422, "Nothing to change."]);
    });

    test("the server's defaults must be ones the app could set, or the server does not start", () => {
      expect(() => loadConfig({ ...process.env, REMINDER_MAX_NUDGES: "20" })).toThrow("REMINDER_MAX_NUDGES must be a whole number from 1 to 10.");
      expect(() => loadConfig({ ...process.env, REMINDER_NUDGE_MINUTES: "2" })).toThrow("REMINDER_NUDGE_MINUTES must be a whole number from 5 to 1440.");
      expect(() => loadConfig({ ...process.env, REMINDER_NUDGE_MINUTES: "soon" })).toThrow("REMINDER_NUDGE_MINUTES must be a whole number from 5 to 1440.");
      expect(loadConfig({ ...process.env, REMINDER_NUDGE_MINUTES: "1440", REMINDER_MAX_NUDGES: "1" }).reminders).toEqual({ nudgeAfterMinutes: 1440, maxNudges: 1 });
      expect(loadConfig({ ...process.env, REMINDER_NUDGE_MINUTES: "", REMINDER_MAX_NUDGES: undefined }).reminders).toEqual({ nudgeAfterMinutes: 60, maxNudges: 3 });
    });

    test("only sensible values are taken, each with a sentence to show", async () => {
      const refused = async (body: Record<string, unknown>) => {
        const response = await api.patch("/api/account", body);
        return [response.status, response.json.message];
      };
      const minutesMessage = "Nudge again after somewhere from 5 minutes to 24 hours, in whole minutes.";
      const countMessage = "Stop after somewhere from 1 to 10 notifications.";
      expect(await refused({ reminder_nudge_minutes: 4 })).toEqual([422, minutesMessage]);
      expect(await refused({ reminder_nudge_minutes: 1441 })).toEqual([422, minutesMessage]);
      expect(await refused({ reminder_nudge_minutes: 7.5 })).toEqual([422, minutesMessage]);
      expect(await refused({ reminder_nudge_minutes: "30" })).toEqual([422, minutesMessage]);
      expect(await refused({ reminder_max_nudges: 0 })).toEqual([422, countMessage]);
      expect(await refused({ reminder_max_nudges: 11 })).toEqual([422, countMessage]);
      expect(await refused({ time_zone: "Mars/Olympus_Mons", reminder_max_nudges: 2 })).toEqual([422, "That is not a time zone."]);
      // Nothing half-applied.
      expect(await settings()).toEqual({ nudge_minutes: 60, max_nudges: 3, nudge_minutes_default: 60, max_nudges_default: 3, nudge_minutes_set: false, max_nudges_set: false });
      expect((await api.patch("/api/account", { reminder_nudge_minutes: 5, reminder_max_nudges: 10 })).json.user.reminders).toMatchObject({ nudge_minutes: 5, max_nudges: 10 });
      expect((await api.patch("/api/account", { reminder_nudge_minutes: 1440, reminder_max_nudges: 1 })).json.user.reminders).toMatchObject({ nudge_minutes: 1440, max_nudges: 1 });
    });
  });

  test("\"got it\" stops the nudging", async () => {
    const id = await reminder("Take the bins out", T0);
    await fireDueReminders(minutes(0));

    const answered = await api.post(`/api/reminders/${id}/acknowledge`);
    expect(answered.status).toBe(200);
    expect(answered.json.reminder).toMatchObject({ status: "acknowledged", sent_count: 1 });
    expect((await api.post(`/api/reminders/${id}/acknowledge`)).json.reminder.status).toBe("acknowledged"); // said twice, no harm

    expect(await fireDueReminders(minutes(600))).toEqual({ sent: 0, nudged: 0, converted: 0 });
    expect(phone.messages).toHaveLength(1);
    expect(await rows("suggestions")).toBe(0);

    const closed = await reminder("Already called off", T0);
    await db().updateTable("reminders").set({ status: "cancelled" }).where("id", "=", closed).execute();
    const refused = await api.post(`/api/reminders/${closed}/acknowledge`);
    expect([refused.status, refused.json.message]).toEqual([409, "This reminder is already closed."]);
  });

  test("cancelling stops it, and a new time starts it afresh", async () => {
    const cancelled = await reminder("Never mind", T0);
    await fireDueReminders(minutes(0));
    await api.patch(`/api/reminders/${cancelled}`, { status: "cancelled" });
    expect(await fireDueReminders(minutes(600))).toEqual({ sent: 0, nudged: 0, converted: 0 });

    const moved = await reminder("Move me", T0);
    await fireDueReminders(minutes(601));
    expect((await reloadReminder(moved)).sent_count).toBe(1);
    const far = "2031-01-01T10:00:00.000Z";
    const patched = await api.patch(`/api/reminders/${moved}`, { remind_at: far });
    expect(patched.json.reminder).toMatchObject({ status: "scheduled", sent_count: 0, remind_at: far });
    const row = await reloadReminder(moved);
    expect([row.next_nudge_at, row.last_sent_at]).toEqual([null, null]);
    expect(await fireDueReminders(minutes(2000))).toEqual({ sent: 0, nudged: 0, converted: 0 });
    expect(await fireDueReminders(new Date(far))).toMatchObject({ sent: 1 });
  });

  test("with no way to push configured, a reminder still goes off on time so the app shows it", async () => {
    setChannels(null); // the real channels, with no credentials set
    const id = await reminder("No devices reachable", T0);
    expect(await notify({ reminder_id: id, title: "x" })).toEqual({ sent: 0, gone: 0, failed: 0, skipped: 1 });

    expect(await fireDueReminders(minutes(0))).toEqual({ sent: 1, nudged: 0, converted: 0 });
    expect((await reloadReminder(id)).status).toBe("sent");
    expect((await api.get("/api/today?date=2026-12-01")).json.reminders.map((row: any) => [row.title, row.status])).toEqual([["No devices reachable", "sent"]]);
    expect((await api.get("/api/push")).json).toEqual({ web_public_key: null, ios: false });
  });

  test("a push that fails does not hold the reminder back, and a device that is gone is forgotten", async () => {
    const failing = recorder("failed");
    const gone = recorder("gone");
    const throwing: Channel = {
      configured: () => true,
      send: async () => {
        throw new Error("network down");
      },
    };
    setChannels({ ios: failing, web: gone, android: throwing });
    const owner = (await db().selectFrom("users").select("id").executeTakeFirstOrThrow()).id;
    await db().insertInto("devices").values({ user_id: owner, platform: "web", push_token: "{}" }).execute();
    await db().insertInto("devices").values({ user_id: owner, platform: "android", push_token: "abc" }).execute();
    await db().insertInto("devices").values({ user_id: owner, platform: "smartwatch", push_token: "xyz" }).execute();

    const id = await reminder("Still marked sent", T0);
    expect(await fireDueReminders(minutes(0))).toMatchObject({ sent: 1 });
    expect((await reloadReminder(id)).status).toBe("sent");
    expect(failing.messages).toHaveLength(1);
    // The gone one is removed; the failed, the throwing and the unknown ones are kept for next time.
    expect((await db().selectFrom("devices").select("platform").orderBy("id").execute()).map((row) => row.platform)).toEqual(["ios", "android", "smartwatch"]);
    expect(await notify({ reminder_id: id, title: "again" })).toEqual({ sent: 0, gone: 0, failed: 2, skipped: 1 });
  });

  describe("answering the check-in", () => {
    async function ignored(title: string, values: { task_id?: number; event_id?: number } = {}): Promise<{ reminderId: number; checkIn: number }> {
      const reminderId = await reminder(title, T0, values);
      for (const at of [0, 60, 120, 180]) await fireDueReminders(minutes(at));
      const row = await db().selectFrom("suggestions").select("id").where("reminder_id", "=", reminderId).executeTakeFirstOrThrow();
      return { reminderId, checkIn: row.id };
    }

    test("done: the reminder is closed and what it was about is marked done", async () => {
      const task = (await api.post("/api/tasks", { title: "Send the form" })).json.task;
      const event = (await api.post("/api/events", { title: "Post office", date: "2026-12-01" })).json.event;
      const forTask = await ignored("Send the form", { task_id: task.id });
      const forEvent = await ignored("Post office", { event_id: event.id });

      const answered = await api.post(`/api/suggestions/${forTask.checkIn}/answer`, { value: "done" });
      expect(answered.json.suggestion).toMatchObject({ status: "accepted", decision: { value: "done" } });
      expect((await reloadReminder(forTask.reminderId)).status).toBe("acknowledged");
      expect(await reloadTask(task.id)).toMatchObject({ status: "done", done_source: "you" });

      await api.post(`/api/suggestions/${forEvent.checkIn}/answer`, { value: "done" });
      expect(await reloadEvent(event.id)).toMatchObject({ status: "done", done_source: "you" });
    });

    test("keep: it is set again for the same time tomorrow, in your own time zone", async () => {
      await api.patch("/api/account", { time_zone: "Asia/Jerusalem" });
      const { reminderId, checkIn } = await ignored("Water the plants"); // 07:00 UTC is 09:00 in Jerusalem

      const before = Date.now();
      const answered = await api.post(`/api/suggestions/${checkIn}/answer`, { value: "keep" });
      expect(answered.status).toBe(200);
      const again = await reloadReminder(reminderId);
      expect([again.status, again.sent_count, again.next_nudge_at]).toEqual(["scheduled", 0, null]);
      // Nine in the morning there, on the day after today there.
      const local = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(again.remind_at);
      expect(local).toBe("09:00");
      const hoursAhead = (again.remind_at.getTime() - before) / 3_600_000;
      expect(hoursAhead).toBeGreaterThan(0);
      expect(hoursAhead).toBeLessThanOrEqual(48);

      // And it fires again when that time comes.
      expect(await fireDueReminders(again.remind_at)).toMatchObject({ sent: 1 });
    });

    test("drop: the reminder is cancelled and what it was about is let go, not deleted", async () => {
      const task = (await api.post("/api/tasks", { title: "Learn the ukulele" })).json.task;
      const event = (await api.post("/api/events", { title: "Ukulele practice", date: "2026-12-01" })).json.event;
      const forTask = await ignored("Learn the ukulele", { task_id: task.id });
      const forEvent = await ignored("Ukulele practice", { event_id: event.id });

      await api.post(`/api/suggestions/${forTask.checkIn}/answer`, { value: "drop" });
      await api.post(`/api/suggestions/${forEvent.checkIn}/answer`, { value: "drop" });
      expect((await reloadReminder(forTask.reminderId)).status).toBe("cancelled");
      expect((await reloadTask(task.id)).status).toBe("dropped");
      expect((await reloadEvent(event.id)).status).toBe("skipped");
      expect([await rows("tasks"), await rows("events"), await rows("reminders")]).toEqual([1, 1, 2]);
    });

    test("a check-in can be dismissed, cannot be accepted, and an answer cannot be reopened", async () => {
      const { reminderId, checkIn } = await ignored("Think about the offer");

      const accepted = await api.post(`/api/suggestions/${checkIn}/accept`);
      expect([accepted.status, accepted.json.message]).toEqual([422, "This one is a question. Answer it instead."]);
      expect((await api.post(`/api/suggestions/${checkIn}/answer`, { value: "later" })).json.message).toBe("That is not one of the choices.");

      expect((await api.post(`/api/suggestions/${checkIn}/dismiss`)).json.suggestion.status).toBe("dismissed");
      expect((await reloadReminder(reminderId)).status).toBe("converted"); // it stays quiet
      expect((await api.post(`/api/suggestions/${checkIn}/reopen`)).json.suggestion.status).toBe("pending");

      await api.post(`/api/suggestions/${checkIn}/answer`, { value: "done" });
      const reopened = await api.post(`/api/suggestions/${checkIn}/reopen`);
      expect([reopened.status, reopened.json.error]).toEqual([409, "not_reversible"]);
    });
  });
});

describe("the schedule in Postgres", () => {
  beforeEach(resetPhase2);
  afterEach(restoreEnvironment);

  test("the reminder job is a pg-boss schedule, and a tick of it sends what is due", async () => {
    const boss = new PgBossQueue(config().databaseUrl, { concurrency: 1, pollingIntervalSeconds: 0.5 });
    const pool = new pg.Pool({ connectionString: config().databaseUrl });
    try {
      let ticks = 0;
      await boss.schedule(REMINDERS_JOB, "* * * * *", async () => {
        ticks += 1;
        await fireDueReminders();
      });
      const schedules = (await pool.query("SELECT name, cron FROM pgboss.schedule WHERE name = $1", [REMINDERS_JOB])).rows;
      expect(schedules).toEqual([{ name: REMINDERS_JOB, cron: "* * * * *" }]);

      // Do not wait for the minute to turn: send the tick the schedule would send.
      const id = await reminder("Due a moment ago", new Date(Date.now() - 1000));
      await boss.send(REMINDERS_JOB, {});
      const deadline = Date.now() + 20_000;
      while ((await reloadReminder(id)).status !== "sent" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
      expect((await reloadReminder(id)).status).toBe("sent");
      expect(ticks).toBeGreaterThanOrEqual(1);
    } finally {
      await pool.end();
      await boss.stop();
    }
  }, 40_000);
});

describe("web push, against a stand-in push service", () => {
  let server: http.Server;
  let received: { path: string; headers: http.IncomingHttpHeaders; body: Buffer }[];
  let answer: number;
  let endpoint: string;
  let api: Client;
  const browser = createECDH("prime256v1");
  const auth = randomBytes(16);
  let vapid: { publicKey: string; privateKey: string };

  const subscription = () =>
    JSON.stringify({ endpoint, expirationTime: null, keys: { p256dh: browser.generateKeys().toString("base64url"), auth: auth.toString("base64url") } });

  beforeEach(async () => {
    await resetPhase2();
    received = [];
    answer = 201;
    server = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        received.push({ path: request.url ?? "", headers: request.headers, body: Buffer.concat(chunks) });
        response.writeHead(answer).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/push/subscriber-1`;

    vapid = generateVAPIDKeys();
    process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
    process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
    process.env.VAPID_SUBJECT = "mailto:owner@example.com";
    resetConfig();

    api = await client();
    await api.signIn(await createOwner());
  });

  afterEach(async () => {
    restoreEnvironment();
    await new Promise((resolve) => server.close(resolve));
  });

  test("a browser registers its subscription, and a due reminder reaches it encrypted for that browser alone", async () => {
    expect((await api.get("/api/push")).json).toEqual({ web_public_key: vapid.publicKey, ios: false });
    const registered = await api.post("/api/devices", { platform: "web", push_token: subscription(), name: "Laptop" });
    expect(registered.status).toBe(201);

    const id = await reminder("Call the bank before five", T0);
    expect(await fireDueReminders(T0)).toMatchObject({ sent: 1 });

    expect(received).toHaveLength(1);
    const [push] = received;
    expect(push!.path).toBe("/push/subscriber-1");
    expect(push!.headers["content-encoding"]).toBe("aes128gcm");
    expect(push!.headers.ttl).toBe("3600");
    expect(push!.headers.urgency).toBe("high");
    // The push service sees only ciphertext.
    expect(push!.body.toString("latin1")).not.toContain("Call the bank");

    // Only the browser's own key opens it, and inside is the id and the title, nothing more.
    const opened = JSON.parse(ece.decrypt(push!.body, { version: "aes128gcm", privateKey: browser, authSecret: auth.toString("base64url") }).toString("utf8"));
    expect(opened).toEqual({ reminder_id: id, title: "Call the bank before five" });

    // Signed with the server's VAPID key, for this push service and no other.
    const authorization = String(push!.headers.authorization);
    const [, token, key] = authorization.match(/^vapid t=([\w.-]+), k=([\w-]+)$/)!;
    expect(key).toBe(vapid.publicKey);
    const [header, claims, signature] = token!.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toMatchObject({ alg: "ES256" });
    const body = JSON.parse(Buffer.from(claims!, "base64url").toString());
    expect(body).toMatchObject({ aud: new URL(endpoint).origin, sub: "mailto:owner@example.com" });
    const point = Buffer.from(vapid.publicKey, "base64url");
    const publicKey = createPublicKey({ key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") }, format: "jwk" });
    expect(createVerify("SHA256").update(`${header}.${claims}`).verify({ key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))).toBe(true);
  });

  test("a subscription the push service says is gone is forgotten; a passing failure is not", async () => {
    await api.post("/api/devices", { platform: "web", push_token: subscription() });

    answer = 503;
    expect(await notify({ reminder_id: 1, title: "x" })).toEqual({ sent: 0, gone: 0, failed: 1, skipped: 0 });
    expect(await rows("devices")).toBe(1);

    answer = 410;
    expect(await notify({ reminder_id: 1, title: "x" })).toEqual({ sent: 0, gone: 1, failed: 0, skipped: 0 });
    expect(await rows("devices")).toBe(0);

    // Something that was never a subscription can never be reached, so it goes too.
    await api.post("/api/devices", { platform: "web", push_token: "not json at all" });
    await api.post("/api/devices", { platform: "web", push_token: JSON.stringify({ endpoint: "ftp://nowhere", keys: {} }) });
    expect(await notify({ reminder_id: 1, title: "x" })).toEqual({ sent: 0, gone: 2, failed: 0, skipped: 0 });
    expect(received).toHaveLength(2);

    // A push service that cannot be reached at all is a failure to try again, not a reason to forget the device.
    await api.post("/api/devices", { platform: "web", push_token: JSON.stringify({ endpoint: "http://127.0.0.1:9/unreachable", keys: { p256dh: browser.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } }) });
    expect(await notify({ reminder_id: 1, title: "x" })).toEqual({ sent: 0, gone: 0, failed: 1, skipped: 0 });
    expect(await rows("devices")).toBe(1);
  });
});

describe("the iPhone, against a stand-in for Apple's push service", () => {
  let server: http2.Http2Server;
  let received: { headers: http2.IncomingHttpHeaders; body: string }[];
  let answer: { status: number; reason?: string };
  let owner: Owner;
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const TOKEN = "9f2c4e6a8b0d1f3a5c7e9b1d3f5a7c9e0b2d4f6a8c0e1a3b5d7f9c1e3a5b7d9f";

  beforeEach(async () => {
    await resetPhase2();
    received = [];
    answer = { status: 200 };
    server = http2.createServer();
    server.on("stream", (stream, headers) => {
      let body = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => (body += chunk));
      stream.on("end", () => {
        received.push({ headers, body });
        stream.respond({ ":status": answer.status, "content-type": "application/json" });
        stream.end(answer.reason ? JSON.stringify({ reason: answer.reason }) : "");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    process.env.APNS_KEY = (keys.privateKey.export({ type: "pkcs8", format: "pem" }) as string).trim().split("\n").join("\\n"); // as pasted on one line
    process.env.APNS_KEY_ID = "ABC123DEFG";
    process.env.APNS_TEAM_ID = "TEAM456XYZ";
    process.env.APNS_BUNDLE_ID = "com.natanzaman.secondself";
    process.env.APNS_HOST = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    resetConfig();
    forgetProviderToken();

    owner = await createOwner();
    await db().insertInto("devices").values({ user_id: owner.user.id, platform: "ios", push_token: TOKEN }).execute();
  });

  afterEach(async () => {
    restoreEnvironment();
    await new Promise((resolve) => server.close(resolve));
  });

  test("a due reminder is posted to the phone's device token, signed with the team's key", async () => {
    const id = await reminder("Leave for the airport", T0);
    expect(await fireDueReminders(T0)).toMatchObject({ sent: 1 });

    expect(received).toHaveLength(1);
    const { headers, body } = received[0]!;
    expect([headers[":method"], headers[":path"]]).toEqual(["POST", `/3/device/${TOKEN}`]);
    expect(headers["apns-topic"]).toBe("com.natanzaman.secondself");
    expect(headers["apns-push-type"]).toBe("alert");
    expect(headers["apns-priority"]).toBe("10");
    expect(Number(headers["apns-expiration"])).toBeGreaterThan(Date.now() / 1000);
    // The id and the title, nothing else. The id goes under "body", the one key
    // expo-notifications hands the app as the notification's data on a tap.
    expect(JSON.parse(body)).toEqual({ aps: { alert: "Leave for the airport", sound: "default" }, body: { reminder_id: id } });

    const [, token] = String(headers.authorization).match(/^bearer ([\w.-]+)$/)!;
    const [header, claims, signature] = token!.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({ alg: "ES256", kid: "ABC123DEFG" });
    const body2 = JSON.parse(Buffer.from(claims!, "base64url").toString());
    expect(body2.iss).toBe("TEAM456XYZ");
    expect(Math.abs(body2.iat - Date.now() / 1000)).toBeLessThan(60);
    expect(createVerify("SHA256").update(`${header}.${claims}`).verify({ key: keys.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))).toBe(true);

    // Apple asks that a token be reused, not minted per request.
    await notify({ reminder_id: id, title: "again" });
    expect(received[1]!.headers.authorization).toBe(headers.authorization);
  });

  test("a track's nudge carries its id and page under body, where the app reads a tapped push's data", async () => {
    await notify({ track_id: 3, title: "Read 10 pages", url: "/tracks/3" });
    expect(JSON.parse(received[0]!.body)).toEqual({ aps: { alert: "Read 10 pages", sound: "default" }, body: { track_id: 3, url: "/tracks/3" } });
    // With a cue, the phone shows it under the title.
    await notify({ track_id: 3, title: "Read 10 pages", body: "after my morning coffee", url: "/tracks/3" });
    expect(JSON.parse(received[1]!.body)).toEqual({ aps: { alert: { title: "Read 10 pages", body: "after my morning coffee" }, sound: "default" }, body: { track_id: 3, url: "/tracks/3" } });
  });

  test("a phone that removed the app is forgotten; other refusals are kept for another try", async () => {
    answer = { status: 429, reason: "TooManyRequests" };
    expect(await notify({ reminder_id: 1, title: "x" })).toEqual({ sent: 0, gone: 0, failed: 1, skipped: 0 });
    answer = { status: 403, reason: "ExpiredProviderToken" };
    expect(await notify({ reminder_id: 1, title: "x" })).toMatchObject({ failed: 1 });
    expect(await rows("devices")).toBe(1);

    answer = { status: 410, reason: "Unregistered" };
    expect(await notify({ reminder_id: 1, title: "x" })).toEqual({ sent: 0, gone: 1, failed: 0, skipped: 0 });
    expect(await rows("devices")).toBe(0);

    const owner = (await db().selectFrom("users").select("id").executeTakeFirstOrThrow()).id;
    await db().insertInto("devices").values({ user_id: owner, platform: "ios", push_token: "aabbccddeeff00112233" }).execute();
    answer = { status: 400, reason: "BadDeviceToken" };
    expect(await notify({ reminder_id: 1, title: "x" })).toMatchObject({ gone: 1 });

    // A token that is not a device token is never put in a request path.
    await db().insertInto("devices").values({ user_id: owner, platform: "ios", push_token: "../../3/device/other" }).execute();
    const before = received.length;
    expect(await notify({ reminder_id: 1, title: "x" })).toMatchObject({ gone: 1 });
    expect(received).toHaveLength(before);
  });

  test("the server says what it can send to", async () => {
    const api = await client();
    await api.signIn(owner);
    expect((await api.get("/api/push")).json).toEqual({ web_public_key: null, ios: true });
    expect(config().push.ios).toMatchObject({ keyId: "ABC123DEFG", teamId: "TEAM456XYZ", bundleId: "com.natanzaman.secondself" });
    expect(config().push.ios!.key).toContain("\n");

    delete process.env.APNS_HOST;
    resetConfig();
    expect(config().push.ios!.host).toBe("https://api.push.apple.com");
    process.env.APNS_ENVIRONMENT = "development";
    resetConfig();
    expect(config().push.ios!.host).toBe("https://api.sandbox.push.apple.com");
  });
});
