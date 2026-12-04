import type { AvoidStats, DailyStats, GoalStats, WeeklyStats } from "@second-self/shared";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { db } from "../src/db";
import { addDays, localDate } from "../src/domain/time";
import { createTrack, markDay, presentTrack, todayIn, trackStats, type StatsDay, type StatsStep, type StatsTrack } from "../src/domain/tracks";
import { Client, client, createOwner } from "./support/helpers";
import { passage, reloadTask, resetPhase2, suggestion } from "./support/phase2";

// Thursday 3 December 2026. Weeks start on Monday 30 November.
const TODAY = "2026-12-03";

function shape(values: Partial<StatsTrack> & Pick<StatsTrack, "kind">): StatsTrack {
  return { status: "active", started_on: "2026-11-16", days_of_week: null, times_per_week: null, target_date: null, target_per_day: null, target_value: null, ...values };
}

const kept = (...days: string[]): StatsDay[] => days.map((day) => ({ day, state: "kept", amount: null }));
const slipped = (...days: string[]): StatsDay[] => days.map((day) => ({ day, state: "slipped", amount: null }));
const amounts = (byDay: Record<string, number>): StatsDay[] => Object.entries(byDay).map(([day, amount]) => ({ day, state: null, amount }));

describe("track stats", () => {
  describe("daily", () => {
    const daily = shape({ kind: "daily", started_on: "2026-11-20" });

    test("today unmarked never breaks the streak; marked, it adds to it", () => {
      const days = kept("2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02");
      const before = trackStats(daily, days, [], TODAY) as DailyStats;
      expect(before).toMatchObject({ kind: "daily", today: TODAY, current_streak: 4, best_streak: 4, kept_last_30: 4, today_state: null, due_today: true });
      const after = trackStats(daily, [...days, ...kept(TODAY)], [], TODAY) as DailyStats;
      expect([after.current_streak, after.best_streak, after.today_state]).toEqual([5, 5, "kept"]);
    });

    test("a missed yesterday ends the streak; the best is kept; the last 14 days are oldest first", () => {
      const stats = trackStats(daily, kept("2026-11-20", "2026-11-21", "2026-11-22", "2026-12-01"), [], TODAY) as DailyStats;
      expect([stats.current_streak, stats.best_streak, stats.kept_last_30]).toEqual([0, 3, 4]);
      expect(stats.last_14).toHaveLength(14);
      expect(stats.last_14[0]).toEqual({ day: "2026-11-20", state: "kept", amount: null });
      expect(stats.last_14[13]).toEqual({ day: TODAY, state: null, amount: null });
      // Marks before the start do not count.
      const early = trackStats(daily, kept("2026-11-19", "2026-11-20"), [], "2026-11-20") as DailyStats;
      expect(early.current_streak).toBe(1);
    });

    test("with a daily count, a day is kept once its amount reaches the target", () => {
      const counted = shape({ kind: "daily", started_on: "2026-11-20", target_per_day: 8 });
      const stats = trackStats(counted, amounts({ "2026-12-01": 9, "2026-12-02": 8, [TODAY]: 5 }), [], TODAY) as DailyStats;
      expect([stats.current_streak, stats.today_state, stats.today_amount]).toEqual([2, null, 5]);
      expect(stats.last_14.at(-1)).toEqual({ day: TODAY, state: null, amount: 5 });
      expect(stats.last_14.at(-2)).toEqual({ day: "2026-12-02", state: "kept", amount: 8 });
    });

    test("paused, done or not yet started: stats still worked out, but not due today", () => {
      const days = kept("2026-12-01", "2026-12-02");
      for (const status of ["paused", "done", "archived"]) {
        const stats = trackStats({ ...daily, status }, days, [], TODAY) as DailyStats;
        expect([stats.due_today, stats.current_streak]).toEqual([false, 2]);
      }
      const later = trackStats({ ...daily, started_on: "2026-12-07" }, [], [], TODAY) as DailyStats;
      expect([later.due_today, later.current_streak, later.best_streak]).toEqual([false, 0, 0]);
    });
  });

  describe("avoid", () => {
    const avoid = shape({ kind: "avoid", started_on: "2026-11-24" });

    test("every day since the start is kept with no slips", () => {
      const stats = trackStats(avoid, [], [], TODAY) as AvoidStats;
      expect(stats).toMatchObject({ current_run: 10, days_since_slip: 9, best_run: 10, slips_last_30: 0, today_state: "kept", due_today: true });
      expect(stats.last_14[0]).toEqual({ day: "2026-11-20", state: null, amount: null });
      expect(stats.last_14[13]).toEqual({ day: TODAY, state: "kept", amount: null });
    });

    test("a slip ends a run and starts the count again", () => {
      const stats = trackStats(avoid, slipped("2026-11-28"), [], TODAY) as AvoidStats;
      expect([stats.current_run, stats.days_since_slip, stats.best_run, stats.slips_last_30]).toEqual([5, 5, 5, 1]);
      const longer = trackStats(avoid, slipped("2026-12-01"), [], TODAY) as AvoidStats;
      expect([longer.current_run, longer.best_run]).toEqual([2, 7]);
    });

    test("a slip today makes the run zero", () => {
      const stats = trackStats(avoid, slipped(TODAY), [], TODAY) as AvoidStats;
      expect([stats.current_run, stats.days_since_slip, stats.best_run, stats.today_state]).toEqual([0, 0, 9, "slipped"]);
    });

    test("started today, and not yet started", () => {
      const fresh = trackStats({ ...avoid, started_on: TODAY }, [], [], TODAY) as AvoidStats;
      expect([fresh.current_run, fresh.days_since_slip, fresh.best_run]).toEqual([1, 0, 1]);
      const later = trackStats({ ...avoid, started_on: "2026-12-04" }, [], [], TODAY) as AvoidStats;
      expect([later.current_run, later.today_state, later.due_today]).toEqual([0, null, false]);
    });
  });

  describe("weekly", () => {
    test("on set days: the streak counts planned days only, and today unmarked does not break it", () => {
      // Monday, Wednesday, Friday from Monday 16 November.
      const weekly = shape({ kind: "weekly", days_of_week: [1, 3, 5] });
      const days = kept("2026-11-16", "2026-11-18", "2026-11-23", "2026-11-25", "2026-11-27", "2026-11-30", "2026-12-02");
      const thursday = trackStats(weekly, days, [], TODAY) as WeeklyStats;
      expect(thursday).toMatchObject({
        week_start: "2026-11-30",
        week_count: 2,
        week_target: 3,
        planned_today: false,
        due_today: false,
        current_streak: 5,
        best_streak: 5,
        streak_unit: "days",
      });
      const friday = trackStats(weekly, days, [], "2026-12-04") as WeeklyStats;
      expect([friday.planned_today, friday.due_today, friday.current_streak]).toEqual([true, true, 5]);
      // A planned day missed breaks it: Friday 4th passed unmarked by Monday 7th.
      const monday = trackStats(weekly, days, [], "2026-12-07") as WeeklyStats;
      expect([monday.current_streak, monday.best_streak, monday.week_start, monday.week_count]).toEqual([0, 5, "2026-12-07", 0]);
    });

    test("by count: whole weeks from Monday to Sunday, and the week in progress never breaks the run", () => {
      const weekly = shape({ kind: "weekly", times_per_week: 2 });
      // Sunday 29 November belongs to the week of 23 November; Monday 30th starts the next.
      const days = kept("2026-11-17", "2026-11-19", "2026-11-23", "2026-11-29", "2026-11-30");
      const stats = trackStats(weekly, days, [], TODAY) as WeeklyStats;
      expect(stats).toMatchObject({ week_start: "2026-11-30", week_count: 1, week_target: 2, current_streak: 2, best_streak: 2, streak_unit: "weeks", planned_today: true });
      const reached = trackStats(weekly, [...days, ...kept(TODAY)], [], TODAY) as WeeklyStats;
      expect([reached.week_count, reached.current_streak, reached.best_streak, reached.today_state]).toEqual([2, 3, 3, "kept"]);
      // Once the week's count is reached before today, today asks nothing.
      const friday = trackStats(weekly, [...days, ...kept(TODAY)], [], "2026-12-04") as WeeklyStats;
      expect([friday.planned_today, friday.due_today]).toEqual([false, false]);
      // A week that fell short breaks the run.
      const short = trackStats(weekly, kept("2026-11-17", "2026-11-19", "2026-11-23", "2026-11-30", "2026-12-01"), [], TODAY) as WeeklyStats;
      expect([short.current_streak, short.best_streak]).toEqual([1, 1]);
    });

    test("a daily count works on weekly tracks too", () => {
      const weekly = shape({ kind: "weekly", times_per_week: 1, target_per_day: 30 });
      const stats = trackStats(weekly, amounts({ "2026-12-01": 20, "2026-12-02": 30 }), [], TODAY) as WeeklyStats;
      expect([stats.week_count, stats.current_streak]).toEqual([1, 1]);
    });
  });

  describe("goal", () => {
    test("steps done of steps that count, the oldest open step next, the value toward the target, days left", () => {
      const goal = shape({ kind: "goal", target_date: "2026-12-31", target_value: 100 });
      const steps: StatsStep[] = [
        { id: 4, title: "Later step", due_on: null, status: "open" },
        { id: 1, title: "Done step", due_on: null, status: "done" },
        { id: 2, title: "Let go", due_on: null, status: "dropped" },
        { id: 3, title: "Next step", due_on: "2026-12-05", status: "open" },
      ];
      const stats = trackStats(goal, amounts({ "2026-11-20": 12.5, "2026-12-01": 30 }), steps, TODAY) as GoalStats;
      expect(stats).toEqual({
        kind: "goal",
        today: TODAY,
        due_today: false,
        steps_done: 1,
        steps_total: 3,
        progress: 1 / 3,
        next_step: { id: 3, title: "Next step", due_on: "2026-12-05" },
        value_total: 42.5,
        target_value: 100,
        days_left: 28,
      });
      const bare = trackStats(shape({ kind: "goal" }), [], [], TODAY) as GoalStats;
      expect([bare.progress, bare.next_step, bare.days_left, bare.value_total]).toEqual([null, null, null, 0]);
    });
  });
});

describe("days in the owner's time zone", () => {
  beforeEach(async () => {
    await resetPhase2();
  });

  test("near midnight, today is the owner's day, not the server's", async () => {
    // 11:30 UTC on 3 December is already 01:30 on 4 December on Kiritimati (UTC+14).
    const now = new Date("2026-12-03T11:30:00Z");
    expect(todayIn("Pacific/Kiritimati", now)).toBe("2026-12-04");
    // 07:30 UTC on 4 December is still 23:30 on 3 December in Los Angeles.
    expect(todayIn("America/Los_Angeles", new Date("2026-12-04T07:30:00Z"))).toBe("2026-12-03");

    const track = await createTrack({ kind: "daily", title: "Stretch", started_on: "2026-12-01" }, "2026-12-04");
    await expect(markDay(track.id, "2026-12-04", { state: "kept" }, todayIn("UTC", now))).rejects.toThrow("That day has not come yet.");
    expect(await markDay(track.id, "2026-12-04", { state: "kept" }, todayIn("Pacific/Kiritimati", now))).toMatchObject({ day: "2026-12-04", state: "kept", source: "you" });

    const shown = await presentTrack(track, todayIn("Pacific/Kiritimati", now));
    expect((shown.stats as DailyStats).today_state).toBe("kept");
    // Seen from a zone where it is still the 3rd, the 4th has not come and does not count.
    const behind = await presentTrack(track, "2026-12-03");
    expect([(behind.stats as DailyStats).today_state, (behind.stats as DailyStats).current_streak]).toEqual([null, 0]);
  });
});

describe("the tracks API", () => {
  let api: Client;
  let today: string;

  const put = (url: string, body: unknown) => api.request("PUT", url, { body });
  const make = async (body: Record<string, unknown>) => {
    const response = await api.post("/api/tracks", body);
    expect(response.status).toBe(201);
    return response.json.track;
  };

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    const owner = await createOwner();
    await api.signIn(owner);
    today = localDate(new Date(), owner.user.time_zone);
  });

  test("every route needs a signed-in owner", async () => {
    const stranger = await client();
    for (const url of ["/api/tracks", "/api/tracks/1", "/api/track-groups"]) expect((await stranger.get(url)).status).toBe(401);
    expect((await stranger.post("/api/tracks", { kind: "daily", title: "Walk" })).status).toBe(401);
    expect((await stranger.request("PUT", `/api/tracks/1/days/${today}`, { body: { state: "kept" } })).status).toBe(401);
    expect((await stranger.post("/api/tracks/1/steps", { title: "Step" })).status).toBe(401);
    expect((await stranger.post("/api/track-groups", { name: "Health" })).status).toBe(401);
    expect((await stranger.patch("/api/track-groups/1", { name: "Health" })).status).toBe(401);
    expect((await stranger.delete("/api/track-groups/1")).status).toBe(401);
  });

  test("makes each shape, starting today unless told otherwise, with its stats", async () => {
    const daily = await make({ kind: "daily", title: "Water", target_per_day: 8, unit: "glasses", nudge_time: "09:30" });
    expect(daily).toMatchObject({ kind: "daily", title: "Water", status: "active", started_on: today, target_per_day: 8, unit: "glasses", nudge_time: "09:30", group_id: null });
    expect(daily.stats).toMatchObject({ kind: "daily", today, current_streak: 0, due_today: true });

    const weekly = await make({ kind: "weekly", title: "Swim", days_of_week: [5, 1, 3], started_on: "2026-11-02" });
    expect([weekly.days_of_week, weekly.times_per_week, weekly.started_on]).toEqual([[1, 3, 5], null, "2026-11-02"]);
    const goal = await make({ kind: "goal", title: "Read 20 books", target_value: 20, unit: "books", target_date: "2027-12-31" });
    expect(goal.stats).toMatchObject({ kind: "goal", steps_total: 0, value_total: 0, target_value: 20 });
    const avoid = await make({ kind: "avoid", title: "No sugar" });
    expect(avoid.stats).toMatchObject({ kind: "avoid", current_run: 1, today_state: "kept" });
  });

  test("refuses a shape that does not fit, in words the owner can read", async () => {
    const refused = async (body: Record<string, unknown>, message: string) => {
      const response = await api.post("/api/tracks", body);
      expect([response.status, response.json.message]).toEqual([422, message]);
    };
    await refused({ kind: "weekly", title: "Swim", days_of_week: [1], times_per_week: 2 }, "A weekly track has either days of the week or a number of times a week, one of the two.");
    await refused({ kind: "weekly", title: "Swim" }, "A weekly track has either days of the week or a number of times a week, one of the two.");
    await refused({ kind: "weekly", title: "Swim", days_of_week: [] }, "Days of the week are 1 (Monday) to 7 (Sunday), each once, at least one.");
    await refused({ kind: "weekly", title: "Swim", days_of_week: [1, 1] }, "Days of the week are 1 (Monday) to 7 (Sunday), each once, at least one.");
    await refused({ kind: "weekly", title: "Swim", days_of_week: [0] }, "Days of the week are 1 (Monday) to 7 (Sunday), each once, at least one.");
    await refused({ kind: "weekly", title: "Swim", times_per_week: 8 }, "Times a week is a whole number from 1 to 7.");
    await refused({ kind: "daily", title: "Swim", days_of_week: [1] }, "A daily track has no days of the week.");
    await refused({ kind: "avoid", title: "Sugar", target_per_day: 3 }, "An avoid track has no daily count.");
    await refused({ kind: "daily", title: "Water", unit: "glasses" }, "A unit goes with a daily count or a target value.");
    await refused({ kind: "goal", title: "Run", target_per_day: 3 }, "A goal track has no daily count.");
    await refused({ kind: "habit", title: "Run" }, "Choose daily, avoid, weekly or goal.");
    await refused({ kind: "daily", title: "  " }, "Give it a title.");
    await refused({ kind: "daily", title: "Run", nudge_time: "25:00" }, "Write times like 09:30.");
    await refused({ kind: "daily", title: "Run", started_on: "2026-02-31" }, "Write the start day like 2026-11-30.");
    await refused({ kind: "daily", title: "Run", group_id: 999 }, "That group does not exist.");
    await refused({ kind: "goal", title: "Run", started_on: "2026-11-10", target_date: "2026-11-01" }, "The target date is before the start.");
  });

  test("marks days: not in the future, not before the start, and only what the shape allows", async () => {
    const start = addDays(today, -10);
    const daily = await make({ kind: "daily", title: "Walk", started_on: start });
    const avoid = await make({ kind: "avoid", title: "No phone in bed", started_on: start });
    const goal = await make({ kind: "goal", title: "Run 100 km", started_on: start, target_value: 100, unit: "km" });
    const counted = await make({ kind: "daily", title: "Water", started_on: start, target_per_day: 8, unit: "glasses" });

    const mark = async (track: { id: number }, day: string, body: Record<string, unknown>, message?: string) => {
      const response = await put(`/api/tracks/${track.id}/days/${day}`, body);
      if (message) expect([response.status, response.json.message]).toEqual([422, message]);
      else expect(response.status).toBe(200);
      return response.json;
    };

    await mark(daily, addDays(today, 1), { state: "kept" }, "That day has not come yet.");
    await mark(daily, addDays(start, -1), { state: "kept" }, "That day is before the track started.");
    await mark(daily, "2026-02-31", { state: "kept" }, "Write the day like 2026-11-30.");
    await mark(daily, today, { state: "slipped" }, "Mark the day kept, or clear it.");
    await mark(daily, today, { state: "kept", amount: 3 }, "This track does not count amounts. Give it a daily count first.");
    await mark(daily, today, { state: "done" }, "A day is kept, slipped, or cleared with null.");
    await mark(avoid, today, { state: "kept" }, "Every day you avoid it is kept already. Mark a slip, or clear it.");
    await mark(goal, today, { state: "kept" }, "A goal's day takes an amount, not kept or slipped.");
    await mark(goal, today, { amount: -1 }, "An amount is a number, zero or more.");
    expect((await put(`/api/tracks/99999/days/${today}`, { state: "kept" })).status).toBe(404);

    const keptToday = await mark(daily, today, { state: "kept", note: "Around the park" });
    expect(keptToday.day).toEqual({ day: today, state: "kept", amount: null, note: "Around the park", source: "you", moment_id: null, moment: null });
    expect(keptToday.track.stats).toMatchObject({ current_streak: 1, today_state: "kept" });
    await mark(daily, addDays(today, -1), { state: "kept" });
    // Marked again without a note, the note stays; null clears the mark (the note stays until cleared too).
    expect((await mark(daily, today, { state: "kept" })).day.note).toBe("Around the park");
    const cleared = await mark(daily, today, { state: null });
    expect(cleared.day).toMatchObject({ state: null, note: "Around the park" });
    expect(cleared.track.stats).toMatchObject({ current_streak: 1, today_state: null });

    const slip = await mark(avoid, addDays(today, -2), { state: "slipped" });
    expect(slip.track.stats).toMatchObject({ current_run: 2, best_run: 8, slips_last_30: 1 });

    expect((await mark(goal, addDays(today, -3), { amount: 5.5 })).day).toMatchObject({ state: null, amount: 5.5 });
    expect((await mark(goal, today, { amount: 4 })).track.stats).toMatchObject({ value_total: 9.5, target_value: 100 });

    // A counted day is kept once its amount reaches the target; "kept" alone records the target.
    expect((await mark(counted, addDays(today, -1), { amount: 5 })).day).toMatchObject({ state: null, amount: 5 });
    expect((await mark(counted, today, { state: "kept" })).day).toMatchObject({ state: "kept", amount: 8 });
    const detail = await api.get(`/api/tracks/${counted.id}`);
    expect(detail.json.days.map((day: any) => [day.day, day.state, day.amount])).toEqual([
      [addDays(today, -1), null, 5],
      [today, "kept", 8],
    ]);
    // A lower target later makes the earlier day kept, read the same everywhere.
    const lowered = await api.patch(`/api/tracks/${counted.id}`, { target_per_day: 5 });
    expect(lowered.json.track.stats).toMatchObject({ current_streak: 2 });
    expect((await api.get(`/api/tracks/${counted.id}`)).json.days[0].state).toBe("kept");
  });

  test("the detail shows the days in a range, 35 by default, and a goal's steps", async () => {
    const daily = await make({ kind: "daily", title: "Walk", started_on: addDays(today, -60) });
    for (const back of [0, 34, 35, 50]) await put(`/api/tracks/${daily.id}/days/${addDays(today, -back)}`, { state: "kept" });
    const detail = await api.get(`/api/tracks/${daily.id}`);
    expect(detail.json.days.map((day: any) => day.day)).toEqual([addDays(today, -34), today]);
    expect(detail.json.steps).toEqual([]);
    const ranged = await api.get(`/api/tracks/${daily.id}?from=${addDays(today, -55)}&to=${addDays(today, -35)}`);
    expect(ranged.json.days.map((day: any) => day.day)).toEqual([addDays(today, -50), addDays(today, -35)]);
    const backwards = await api.get(`/api/tracks/${daily.id}?from=${today}&to=${addDays(today, -1)}`);
    expect([backwards.status, backwards.json.message]).toEqual([422, "The first day is after the last day."]);
    expect((await api.get(`/api/tracks/${daily.id}?from=yesterday`)).status).toBe(422);
    expect((await api.get("/api/tracks/99999")).status).toBe(404);

    const goal = await make({ kind: "goal", title: "Learn Spanish" });
    const first = await api.post(`/api/tracks/${goal.id}/steps`, { title: "Find a class", due_on: addDays(today, 3) });
    expect(first.status).toBe(201);
    expect(first.json.task).toMatchObject({ title: "Find a class", status: "open", track_id: goal.id, due_on: addDays(today, 3) });
    const second = await api.post(`/api/tracks/${goal.id}/steps`, { title: "Buy a book" });
    const third = await api.post(`/api/tracks/${goal.id}/steps`, { title: "Pick an app" });
    // Done and edits go through the task routes.
    await api.patch(`/api/tasks/${first.json.task.id}`, { status: "done" });
    await api.patch(`/api/tasks/${third.json.task.id}`, { status: "dropped" });

    const goalDetail = await api.get(`/api/tracks/${goal.id}`);
    expect(goalDetail.json.steps.map((step: any) => [step.title, step.status])).toEqual([
      ["Buy a book", "open"],
      ["Find a class", "done"],
      ["Pick an app", "dropped"],
    ]);
    expect(goalDetail.json.track.stats).toMatchObject({ steps_done: 1, steps_total: 2, progress: 0.5, next_step: { id: second.json.task.id, title: "Buy a book" } });

    const notGoal = await api.post(`/api/tracks/${daily.id}/steps`, { title: "Walk further" });
    expect([notGoal.status, notGoal.json.message]).toEqual([422, "Only a goal has steps."]);
  });

  test("a task takes a track only when it is a goal's", async () => {
    const daily = await make({ kind: "daily", title: "Walk" });
    const goal = await make({ kind: "goal", title: "Learn Spanish" });

    const onGoal = await api.post("/api/tasks", { title: "Find a class", track_id: goal.id });
    expect([onGoal.status, onGoal.json.task.track_id]).toEqual([201, goal.id]);
    for (const track_id of [daily.id, 99999]) {
      const refused = await api.post("/api/tasks", { title: "Walk further", track_id });
      expect([refused.status, refused.json.message]).toEqual([422, "That goal does not exist."]);
    }
    const plain = await api.post("/api/tasks", { title: "Call the bank" });
    expect(plain.json.task.track_id).toBeNull();
    expect((await api.patch(`/api/tasks/${plain.json.task.id}`, { track_id: daily.id })).status).toBe(422);
    expect((await api.patch(`/api/tasks/${plain.json.task.id}`, { track_id: goal.id })).json.task.track_id).toBe(goal.id);
    // Other edits leave the track as it is; null takes it off.
    expect((await api.patch(`/api/tasks/${plain.json.task.id}`, { title: "Call the bank today" })).json.task.track_id).toBe(goal.id);
    expect((await api.patch(`/api/tasks/${plain.json.task.id}`, { track_id: null })).json.task.track_id).toBeNull();
  });

  test("changes and archives a track, which still fits its shape; tracks are never deleted", async () => {
    const weekly = await make({ kind: "weekly", title: "Swim", days_of_week: [1, 3] });
    const both = await api.patch(`/api/tracks/${weekly.id}`, { times_per_week: 2 });
    expect([both.status, both.json.message]).toEqual([422, "A weekly track has either days of the week or a number of times a week, one of the two."]);
    const switched = await api.patch(`/api/tracks/${weekly.id}`, { days_of_week: null, times_per_week: 2, title: "Swim laps", notes: "Lane 3", nudge_time: "07:00" });
    expect(switched.json.track).toMatchObject({ title: "Swim laps", days_of_week: null, times_per_week: 2, notes: "Lane 3", nudge_time: "07:00", kind: "weekly" });
    expect((await api.patch(`/api/tracks/${weekly.id}`, { kind: "daily" })).json.track.kind).toBe("weekly");
    expect((await api.patch(`/api/tracks/${weekly.id}`, { status: "deleted" })).status).toBe(422);

    const paused = await api.patch(`/api/tracks/${weekly.id}`, { status: "paused" });
    expect(paused.json.track.stats.due_today).toBe(false);
    const daily = await make({ kind: "daily", title: "Walk" });
    const done = await make({ kind: "daily", title: "Old habit" });
    await api.patch(`/api/tracks/${done.id}`, { status: "done" });
    const archived = await make({ kind: "avoid", title: "Gone" });
    await api.patch(`/api/tracks/${archived.id}`, { status: "archived" });

    // Active before paused; done and archived only when asked for.
    expect((await api.get("/api/tracks")).json.tracks.map((track: any) => track.title)).toEqual(["Walk", "Swim laps"]);
    expect((await api.get("/api/tracks?status=archived")).json.tracks.map((track: any) => track.title)).toEqual(["Gone"]);
    expect((await api.get("/api/tracks?status=all")).json.tracks.map((track: any) => track.title)).toEqual(["Walk", "Swim laps", "Old habit", "Gone"]);
    expect((await api.get("/api/tracks?status=bogus")).status).toBe(422);
    expect((await api.delete(`/api/tracks/${daily.id}`)).status).toBe(404);
    expect(await db().selectFrom("tracks").select("id").execute()).toHaveLength(4);
  });

  test("groups are labels: ordered, renamed, and deleting one ungroups its tracks", async () => {
    const health = (await api.post("/api/track-groups", { name: "Health" })).json.group;
    const work = (await api.post("/api/track-groups", { name: "Work" })).json.group;
    expect([health.position, work.position]).toEqual([0, 1]);
    const first = await api.post("/api/track-groups", { name: "Mind", position: 0 });
    expect(first.status).toBe(201);
    expect((await api.post("/api/track-groups", { name: " " })).json.message).toBe("Give it a name.");

    const walk = await make({ kind: "daily", title: "Walk", group_id: health.id });
    const run = await make({ kind: "daily", title: "Run" });
    expect((await api.patch(`/api/tracks/${run.id}`, { group_id: health.id })).json.track.group_id).toBe(health.id);
    expect((await api.patch(`/api/tracks/${run.id}`, { group_id: 99999 })).json.message).toBe("That group does not exist.");

    const renamed = await api.patch(`/api/track-groups/${work.id}`, { name: "Craft", position: 5 });
    expect(renamed.json.group).toMatchObject({ id: work.id, name: "Craft", position: 5 });
    expect((await api.get("/api/track-groups")).json.groups.map((group: any) => group.name)).toEqual(["Health", "Mind", "Craft"]);
    expect((await api.get("/api/tracks")).json.groups.map((group: any) => group.name)).toEqual(["Health", "Mind", "Craft"]);

    const deleted = await api.delete(`/api/track-groups/${health.id}`);
    expect(deleted.json.groups.map((group: any) => group.name)).toEqual(["Mind", "Craft"]);
    const tracks = (await api.get("/api/tracks")).json.tracks;
    expect(tracks.map((track: any) => [track.title, track.group_id])).toEqual([
      ["Walk", null],
      ["Run", null],
    ]);
    expect(walk.group_id).toBe(health.id);
    expect((await api.delete(`/api/track-groups/${health.id}`)).status).toBe(404);
    expect((await api.patch("/api/track-groups/99999", { name: "X" })).status).toBe(404);
  });

  test("an accepted goal becomes a goal track with its first step on it; undo archives it and accepting again brings it back", async () => {
    const at = await passage("I want to run a marathon next year.", "2026-11-20");
    const row = await suggestion("goal", "Run a marathon", { at, proposal: { first_step: "Sign up for a 10k" } });

    const accepted = await api.post(`/api/suggestions/${row.id}/accept`);
    expect(accepted.status).toBe(200);
    const memory = await db().selectFrom("core_memories").selectAll().executeTakeFirstOrThrow();
    expect(accepted.json.track).toMatchObject({ kind: "goal", title: "Run a marathon", status: "active", started_on: "2026-11-20", suggestion_id: row.id, core_memory_id: memory.id });
    expect(accepted.json.track.stats).toMatchObject({ steps_done: 0, steps_total: 1, next_step: { id: accepted.json.task.id, title: "Sign up for a 10k" } });
    expect(accepted.json.task.track_id).toBe(accepted.json.track.id);
    expect(accepted.json.suggestion.result.track_id).toBe(accepted.json.track.id);

    const reopened = await api.post(`/api/suggestions/${row.id}/reopen`);
    expect(reopened.json.suggestion.result).toBeNull();
    const archived = await db().selectFrom("tracks").selectAll().executeTakeFirstOrThrow();
    expect([archived.id, archived.status]).toEqual([accepted.json.track.id, "archived"]);
    expect((await reloadTask(accepted.json.task.id)).status).toBe("dropped");
    expect((await api.get("/api/tracks")).json.tracks).toEqual([]);

    // Accepted again (renamed this time): the same track comes back, with a new first step on it.
    const again = await api.post(`/api/suggestions/${row.id}/accept`, { changes: { title: "Run the Berlin marathon" } });
    expect(again.json.track).toMatchObject({ id: accepted.json.track.id, status: "active", title: "Run a marathon" });
    expect(again.json.task.track_id).toBe(accepted.json.track.id);
    expect(again.json.track.stats).toMatchObject({ steps_done: 0, steps_total: 1, next_step: { id: again.json.task.id } });
    expect(await db().selectFrom("tracks").select("id").execute()).toHaveLength(1);

    // A goal with no first step still gets its track, started today when no entry gives a day.
    const bare = await suggestion("goal", "Read more poetry");
    const plain = await api.post(`/api/suggestions/${bare.id}/accept`);
    expect(plain.json.task).toBeUndefined();
    expect(plain.json.track).toMatchObject({ title: "Read more poetry", started_on: today, suggestion_id: bare.id });

    // Other kinds make no track, and undoing them touches none.
    const task = await suggestion("task", "Email the landlord", { at });
    const taskAccepted = await api.post(`/api/suggestions/${task.id}/accept`);
    expect(taskAccepted.json.track).toBeUndefined();
    expect(taskAccepted.json.suggestion.result).toEqual({ task_id: taskAccepted.json.task.id });
    expect(taskAccepted.json.task.track_id).toBeNull();
    await api.post(`/api/suggestions/${task.id}/reopen`);
    expect((await db().selectFrom("tracks").select("status").orderBy("id").execute()).map((track) => track.status)).toEqual(["active", "active"]);
  });
});

describe("the database holds the shapes too", () => {
  test("refuses a track that does not fit its shape, and a day with no mark", async () => {
    const insert = (values: Record<string, unknown>) =>
      db()
        .insertInto("tracks")
        .values({ kind: "daily", title: "Walk", started_on: "2026-11-01", ...values } as never)
        .execute();
    await expect(insert({ kind: "weekly", days_of_week: [1], times_per_week: 2 })).rejects.toThrow(/tracks_shape/);
    await expect(insert({ kind: "weekly" })).rejects.toThrow(/tracks_shape/);
    await expect(insert({ kind: "weekly", days_of_week: [0] })).rejects.toThrow(/days_of_week/);
    await expect(insert({ kind: "avoid", target_per_day: 2 })).rejects.toThrow(/tracks_shape/);
    await expect(insert({ unit: "km" })).rejects.toThrow(/tracks_unit/);
    await expect(insert({ nudge_time: "24:00" })).rejects.toThrow(/nudge_time/);
    await insert({});
    const track = await db().selectFrom("tracks").select("id").executeTakeFirstOrThrow();
    await expect(db().insertInto("track_days").values({ track_id: track.id, day: "2026-11-02" }).execute()).rejects.toThrow(/track_days_mark/);
    await db().insertInto("track_days").values({ track_id: track.id, day: "2026-11-02", state: "kept" }).execute();
    await expect(db().insertInto("track_days").values({ track_id: track.id, day: "2026-11-02", state: "kept" }).execute()).rejects.toThrow(/track_days_one_per_day/);
  });
});

describe("the export", () => {
  test("carries the groups, tracks and days", async () => {
    const api = await client();
    await api.signIn(await createOwner());
    const group = (await api.post("/api/track-groups", { name: "Health" })).json.group;
    const track = (await api.post("/api/tracks", { kind: "daily", title: "Walk", group_id: group.id, started_on: "2026-11-01" })).json.track;
    await api.request("PUT", `/api/tracks/${track.id}/days/2026-11-02`, { body: { state: "kept" } });

    const response = await api.get("/api/export");
    expect(response.status).toBe(200);
    const dir = mkdtempSync(path.join(os.tmpdir(), "export-"));
    try {
      writeFileSync(path.join(dir, "export.zip"), response.raw);
      execFileSync("unzip", ["-q", path.join(dir, "export.zip"), "journal.json", "-d", dir]);
      const journal = JSON.parse(readFileSync(path.join(dir, "journal.json"), "utf8"));
      expect(journal.track_groups.map((row: any) => row.name)).toEqual(["Health"]);
      expect(journal.tracks.map((row: any) => [row.title, row.group_id])).toEqual([["Walk", group.id]]);
      expect(journal.track_days.map((row: any) => [row.track_id, row.day, row.state])).toEqual([[track.id, "2026-11-02", "kept"]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("review fixes", () => {
  let api: Client;
  let today: string;

  const put = (url: string, body: unknown) => api.request("PUT", url, { body });
  const make = async (body: Record<string, unknown>) => {
    const response = await api.post("/api/tracks", body);
    expect(response.status).toBe(201);
    return response.json.track;
  };
  const daysOf = async (id: number) => (await api.get(`/api/tracks/${id}`)).json.days.map((day: any) => [day.day, day.state, day.amount, day.note]);

  beforeEach(async () => {
    await resetPhase2();
    api = await client();
    const owner = await createOwner();
    await api.signIn(owner);
    today = localDate(new Date(), owner.user.time_zone);
  });

  test("switching a track's count mode converts its marked days, keeping the history", async () => {
    const track = await make({ kind: "daily", title: "Water", started_on: addDays(today, -5) });
    await put(`/api/tracks/${track.id}/days/${addDays(today, -2)}`, { state: "kept" });
    await put(`/api/tracks/${track.id}/days/${addDays(today, -1)}`, { state: "kept" });

    const counted = await api.patch(`/api/tracks/${track.id}`, { target_per_day: 8, unit: "glasses" });
    expect(counted.status).toBe(200);
    expect(counted.json.track.stats).toMatchObject({ current_streak: 2, best_streak: 2 });
    expect(await daysOf(track.id)).toEqual([
      [addDays(today, -2), "kept", 8, null],
      [addDays(today, -1), "kept", 8, null],
    ]);

    // A partial day today, then back to plain marks: full days stay kept, the partial is kept as an amount but not kept.
    await put(`/api/tracks/${track.id}/days/${today}`, { amount: 3 });
    const plain = await api.patch(`/api/tracks/${track.id}`, { target_per_day: null, unit: null });
    expect(plain.status).toBe(200);
    expect(plain.json.track.stats).toMatchObject({ current_streak: 2, today_state: null });
    expect(await daysOf(track.id)).toEqual([
      [addDays(today, -2), "kept", null, null],
      [addDays(today, -1), "kept", null, null],
      [today, null, 3, null],
    ]);

    // A changed target within count mode is simply read on the new target.
    await api.patch(`/api/tracks/${track.id}`, { target_per_day: 4, unit: "glasses" });
    await api.patch(`/api/tracks/${track.id}`, { target_per_day: 3 });
    expect((await api.get(`/api/tracks/${track.id}`)).json.track.stats).toMatchObject({ current_streak: 3, today_state: "kept" });
  });

  test("the start day is bounded, the range asked for too, and the start can move only where no marks are left behind", async () => {
    const refused = async (body: Record<string, unknown>) => {
      const response = await api.post("/api/tracks", { kind: "daily", title: "Walk", ...body });
      expect(response.status).toBe(422);
      return response.json.message;
    };
    expect(await refused({ started_on: "1026-01-01" })).toBe("Start on 1 January 2000 or later.");
    expect(await refused({ started_on: "0000-01-01" })).toBe("Write the start day like 2026-11-30.");
    expect(await refused({ started_on: "1999-12-31" })).toBe("Start on 1 January 2000 or later.");
    expect(await refused({ started_on: addDays(today, 367) })).toBe("Start within a year from today.");
    expect((await make({ kind: "daily", title: "Later", started_on: addDays(today, 366) })).started_on).toBe(addDays(today, 366));
    const track = await make({ kind: "daily", title: "Walk", started_on: "2000-01-01" });

    for (const from of ["1999-12-31", "0000-01-01"]) {
      const response = await api.get(`/api/tracks/${track.id}?from=${from}`);
      expect(response.status).toBe(422);
    }

    const moved = await make({ kind: "daily", title: "Run", started_on: addDays(today, -10) });
    await put(`/api/tracks/${moved.id}/days/${addDays(today, -8)}`, { state: "kept" });
    expect((await api.patch(`/api/tracks/${moved.id}`, { started_on: addDays(today, -20) })).json.track.started_on).toBe(addDays(today, -20));
    const past = await api.patch(`/api/tracks/${moved.id}`, { started_on: addDays(today, -5) });
    expect([past.status, past.json.message]).toEqual([422, "There are marked days before that start. Clear them first."]);
    expect((await api.patch(`/api/tracks/${moved.id}`, { started_on: "1999-01-01" })).status).toBe(422);
  });

  test("a note alone keeps the day's mark, an explicit null clears it, and a note can stand alone", async () => {
    const daily = await make({ kind: "daily", title: "Walk", started_on: addDays(today, -3) });
    await put(`/api/tracks/${daily.id}/days/${today}`, { state: "kept" });
    const noted = await put(`/api/tracks/${daily.id}/days/${today}`, { note: "Felt good" });
    expect([noted.status, noted.json.day]).toEqual([200, expect.objectContaining({ state: "kept", note: "Felt good" })]);
    const unmarked = await put(`/api/tracks/${daily.id}/days/${today}`, { state: null });
    expect(unmarked.json.day).toMatchObject({ state: null, note: "Felt good" });
    expect(unmarked.json.track.stats.today_state).toBeNull();
    expect((await put(`/api/tracks/${daily.id}/days/${today}`, { state: null, note: null })).json.day).toBeNull();
    expect(await db().selectFrom("track_days").select("id").execute()).toHaveLength(0);

    const avoid = await make({ kind: "avoid", title: "No sugar", started_on: addDays(today, -3) });
    const close = await put(`/api/tracks/${avoid.id}/days/${today}`, { note: "Close call" });
    expect([close.status, close.json.day]).toEqual([200, expect.objectContaining({ state: null, note: "Close call" })]);
    expect(close.json.track.stats).toMatchObject({ today_state: "kept", current_run: 4 });

    const counted = await make({ kind: "daily", title: "Water", started_on: addDays(today, -3), target_per_day: 8 });
    await put(`/api/tracks/${counted.id}/days/${today}`, { amount: 5 });
    expect((await put(`/api/tracks/${counted.id}/days/${today}`, { note: "Hot day" })).json.day).toMatchObject({ amount: 5, note: "Hot day" });
  });

  test("undoing a goal leaves the steps the owner added open on its track", async () => {
    const at = await passage("I want to learn to sail.", "2026-11-20");
    const row = await suggestion("goal", "Learn to sail", { at, proposal: { first_step: "Find a course" } });
    const accepted = await api.post(`/api/suggestions/${row.id}/accept`);
    const own = await api.post(`/api/tracks/${accepted.json.track.id}/steps`, { title: "Buy gloves" });

    await api.post(`/api/suggestions/${row.id}/reopen`);
    expect((await reloadTask(accepted.json.task.id)).status).toBe("dropped");
    const kept = await reloadTask(own.json.task.id);
    expect([kept.status, kept.track_id]).toEqual(["open", accepted.json.track.id]);
  });

  test("accepting a goal again brings its track back as it was before the undo", async () => {
    const at = await passage("I want to learn to sail.", "2026-11-20");
    const finished = await suggestion("goal", "Learn to sail", { at });
    const first = await api.post(`/api/suggestions/${finished.id}/accept`);
    await api.patch(`/api/tracks/${first.json.track.id}`, { status: "done" });
    await api.post(`/api/suggestions/${finished.id}/reopen`);
    expect((await api.get(`/api/tracks/${first.json.track.id}`)).json.track.status).toBe("archived");
    expect((await api.post(`/api/suggestions/${finished.id}/accept`)).json.track.status).toBe("done");

    // One the owner archived before the undo stays archived.
    const shelved = await suggestion("goal", "Learn the cello", { at });
    const second = await api.post(`/api/suggestions/${shelved.id}/accept`);
    await api.patch(`/api/tracks/${second.json.track.id}`, { status: "archived" });
    await api.post(`/api/suggestions/${shelved.id}/reopen`);
    expect((await api.post(`/api/suggestions/${shelved.id}/accept`)).json.track.status).toBe("archived");
  });

  test("a date that does not belong to the shape gets the shape's sentence, not the date format's", async () => {
    const shapeWrong = await api.post("/api/tracks", { kind: "daily", title: "Walk", target_date: "2026-12-31" });
    expect([shapeWrong.status, shapeWrong.json.message]).toEqual([422, "A daily track has no target date."]);
    const notADay = await api.post("/api/tracks", { kind: "goal", title: "Sail", target_date: "2026-02-31" });
    expect([notADay.status, notADay.json.message]).toEqual([422, "Write the target date like 2026-11-30."]);
  });
});
