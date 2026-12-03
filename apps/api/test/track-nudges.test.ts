import type { CreateTrackRequest } from "@second-self/shared";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { db } from "../src/db";
import { fireDueReminders, fireTrackNudges } from "../src/domain/reminder-engine";
import { createTrack, markDay } from "../src/domain/tracks";
import { setChannels, type Channel, type PushMessage } from "../src/notify";
import { createOwner } from "./support/helpers";
import { resetPhase2 } from "./support/phase2";

// Track nudges, with a fake clock. The owner lives in Lisbon, an hour ahead of
// UTC in summer and level with it in winter; these days are in winter, so
// 07:30 UTC is 07:30 there. Thursday 3 December 2026; the week began Monday 30 November.
const TODAY = "2026-12-03";
const at = (day: string, clock: string) => new Date(`${day}T${clock}:00Z`);

function recorder(): Channel & { messages: PushMessage[] } {
  const channel = {
    messages: [] as PushMessage[],
    configured: () => true,
    async send(_token: string, message: PushMessage) {
      channel.messages.push(message);
      return "sent" as const;
    },
  };
  return channel;
}

async function track(values: CreateTrackRequest, startedOn = "2026-11-23"): Promise<number> {
  return (await createTrack({ started_on: startedOn, ...values }, TODAY)).id;
}

describe("track nudges", () => {
  let phone: ReturnType<typeof recorder>;

  beforeEach(async () => {
    await resetPhase2();
    const owner = await createOwner();
    await db().updateTable("users").set({ time_zone: "Europe/Lisbon" }).where("id", "=", owner.user.id).execute();
    phone = recorder();
    setChannels({ ios: phone });
    await db().insertInto("devices").values({ user_id: owner.user.id, platform: "ios", push_token: "a1b2c3d4e5f60718" }).execute();
  });

  afterEach(() => setChannels(null));

  test("a daily track is nudged once at its time, with its title and nothing else", async () => {
    const id = await track({ kind: "daily", title: "Read 10 pages", nudge_time: "07:30" });

    expect(await fireTrackNudges(at(TODAY, "07:29"))).toEqual({ nudged: 0 });
    expect(await fireTrackNudges(at(TODAY, "07:30"))).toEqual({ nudged: 1 });
    expect(phone.messages).toEqual([{ track_id: id, title: "Read 10 pages", url: `/tracks/${id}` }]);

    // The next ticks that day send nothing more.
    expect(await fireTrackNudges(at(TODAY, "07:31"))).toEqual({ nudged: 0 });
    expect(await fireTrackNudges(at(TODAY, "08:15"))).toEqual({ nudged: 0 });
    expect(phone.messages).toHaveLength(1);
    expect((await db().selectFrom("tracks").select("nudged_on").where("id", "=", id).executeTakeFirstOrThrow()).nudged_on).toBe(TODAY);

    // The next day, again.
    expect(await fireTrackNudges(at("2026-12-04", "07:30"))).toEqual({ nudged: 1 });
    expect(phone.messages).toHaveLength(2);
  });

  test("the time is the owner's own: 07:30 in New York is 12:30 UTC", async () => {
    await db().updateTable("users").set({ time_zone: "America/New_York" }).execute();
    await track({ kind: "daily", title: "Stretch", nudge_time: "07:30" });
    expect(await fireTrackNudges(at(TODAY, "07:30"))).toEqual({ nudged: 0 });
    expect(await fireTrackNudges(at(TODAY, "12:30"))).toEqual({ nudged: 1 });
  });

  test("a day already kept is not nudged; nor is a counted day that reached its target", async () => {
    const ticked = await track({ kind: "daily", title: "Read", nudge_time: "07:30" });
    await markDay(ticked, TODAY, { state: "kept" }, TODAY);
    const counted = await track({ kind: "daily", title: "Water", nudge_time: "07:30", target_per_day: 8, unit: "glasses" });
    await markDay(counted, TODAY, { amount: 8 }, TODAY);
    const partly = await track({ kind: "daily", title: "Walk", nudge_time: "07:30", target_per_day: 30, unit: "minutes" });
    await markDay(partly, TODAY, { amount: 10 }, TODAY);

    await fireTrackNudges(at(TODAY, "07:30"));
    expect(phone.messages.map((message) => message.title)).toEqual(["Walk"]);
  });

  test("weekly on set days: nudged only on a planned day", async () => {
    // Monday, Wednesday and Friday. 3 December is a Thursday.
    await track({ kind: "weekly", title: "Gym", nudge_time: "18:00", days_of_week: [1, 3, 5] });
    expect(await fireTrackNudges(at(TODAY, "18:00"))).toEqual({ nudged: 0 });
    expect(await fireTrackNudges(at("2026-12-04", "18:00"))).toEqual({ nudged: 1 });
  });

  test("weekly by count: nudged while the week's count is not reached, not after", async () => {
    const id = await track({ kind: "weekly", title: "Swim", nudge_time: "09:00", times_per_week: 2 });
    expect(await fireTrackNudges(at(TODAY, "09:00"))).toEqual({ nudged: 1 });
    await markDay(id, "2026-11-30", { state: "kept" }, TODAY);
    await markDay(id, "2026-12-01", { state: "kept" }, TODAY);
    // Twice this week already: nothing asked of Friday.
    expect(await fireTrackNudges(at("2026-12-04", "09:00"))).toEqual({ nudged: 0 });
    // A new week starts the count again (Monday 7 December).
    expect(await fireTrackNudges(at("2026-12-07", "09:00"))).toEqual({ nudged: 1 });
  });

  test("nothing nudges for a paused, done or archived track, an avoid track, a goal, a track not yet started, or one with no nudge time", async () => {
    for (const status of ["paused", "done", "archived"] as const) {
      const id = await track({ kind: "daily", title: `Daily ${status}`, nudge_time: "07:30" });
      await db().updateTable("tracks").set({ status }).where("id", "=", id).execute();
    }
    await track({ kind: "avoid", title: "No phone in bed", nudge_time: "07:30" });
    await track({ kind: "goal", title: "Run a half marathon", nudge_time: "07:30" });
    await track({ kind: "daily", title: "Later", nudge_time: "07:30" }, "2026-12-05");
    await track({ kind: "daily", title: "Quiet" });

    expect(await fireTrackNudges(at(TODAY, "07:30"))).toEqual({ nudged: 0 });
    expect(phone.messages).toEqual([]);
    // The one not yet started is nudged from its start.
    expect(await fireTrackNudges(at("2026-12-05", "07:30"))).toEqual({ nudged: 1 });
    expect(phone.messages.map((message) => message.title)).toEqual(["Later"]);
  });

  test("only within the hour after its time: a time set to one already past waits for the next day", async () => {
    const id = await track({ kind: "daily", title: "Journal", nudge_time: "07:30" });
    expect(await fireTrackNudges(at(TODAY, "08:30"))).toEqual({ nudged: 0 });
    expect(await fireTrackNudges(at(TODAY, "08:29"))).toEqual({ nudged: 1 });
    // Moved later the same day after it went out: not again today.
    await db().updateTable("tracks").set({ nudge_time: "21:00" }).where("id", "=", id).execute();
    expect(await fireTrackNudges(at(TODAY, "21:00"))).toEqual({ nudged: 0 });
    expect(await fireTrackNudges(at("2026-12-04", "21:00"))).toEqual({ nudged: 1 });
  });

  test("two ticks at once send one nudge", async () => {
    await track({ kind: "daily", title: "Meditate", nudge_time: "07:30" });
    const reports = await Promise.all([fireTrackNudges(at(TODAY, "07:30")), fireTrackNudges(at(TODAY, "07:30")), fireTrackNudges(at(TODAY, "07:31"))]);
    expect(reports.reduce((sum, report) => sum + report.nudged, 0)).toBe(1);
    expect(phone.messages).toHaveLength(1);
  });

  test("track nudges and reminders go through the same delivery, and neither touches the other", async () => {
    await track({ kind: "daily", title: "Read", nudge_time: "07:30" });
    const reminder = await db().insertInto("reminders").values({ title: "Call Dana", remind_at: at(TODAY, "07:30") }).returning("id").executeTakeFirstOrThrow();
    expect(await fireDueReminders(at(TODAY, "07:30"))).toEqual({ sent: 1, nudged: 0, converted: 0 });
    expect(await fireTrackNudges(at(TODAY, "07:30"))).toEqual({ nudged: 1 });
    expect(phone.messages).toEqual([
      { reminder_id: reminder.id, title: "Call Dana" },
      { track_id: 1, title: "Read", url: "/tracks/1" },
    ]);
  });

  test("with no owner yet, nothing happens", async () => {
    await db().deleteFrom("devices").execute();
    await db().deleteFrom("sessions").execute();
    await db().deleteFrom("users").execute();
    expect(await fireTrackNudges(at(TODAY, "07:30"))).toEqual({ nudged: 0 });
  });
});
