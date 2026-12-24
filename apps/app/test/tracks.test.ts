import type { DayCell, Track, TrackStats } from "@second-self/shared";
import { describe, expect, it } from "vitest";
import { addMonths, cellState, daysLeftText, marksOf, monthGrid, parseAmount, recentStrip, sections, shapeText, standingText, tally, weekStrip } from "../src/lib/tracks";

// Thursday 3 December 2026; the week began on Monday 30 November.
const TODAY = "2026-12-03";

function last14(cells: Record<string, Partial<DayCell>> = {}): DayCell[] {
  return Array.from({ length: 14 }, (_, index) => {
    const day = new Date(Date.parse(`${TODAY}T00:00:00Z`) + (index - 13) * 86_400_000).toISOString().slice(0, 10);
    return { day, state: null, amount: null, ...cells[day] };
  });
}

function track(values: Partial<Track> & Pick<Track, "kind">, stats: Partial<TrackStats> = {}): Track {
  const kind = values.kind;
  const base = { kind, today: TODAY, due_today: true, last_14: last14(), today_state: null, today_amount: null } as Record<string, unknown>;
  return {
    id: 1,
    title: "A track",
    group_id: null,
    notes: null,
    started_on: "2026-11-16",
    status: "active",
    nudge_time: null,
    cue: null,
    target_per_day: null,
    unit: null,
    days_of_week: null,
    times_per_week: null,
    target_date: null,
    target_value: null,
    suggestion_id: null,
    core_memory_id: null,
    created_at: "2026-11-16T08:00:00.000Z",
    updated_at: "2026-11-16T08:00:00.000Z",
    ...values,
    stats: { ...base, ...stats } as TrackStats,
  };
}

describe("shapeText", () => {
  it("says each shape in a few words", () => {
    expect(shapeText(track({ kind: "daily" }))).toBe("Every day");
    expect(shapeText(track({ kind: "daily", target_per_day: 8, unit: "glasses" }))).toBe("8 glasses a day");
    expect(shapeText(track({ kind: "avoid" }))).toBe("Stop doing");
    expect(shapeText(track({ kind: "goal" }))).toBe("Goal");
    expect(shapeText(track({ kind: "weekly", days_of_week: [5, 1, 3] }))).toBe("Mon, Wed, Fri");
    expect(shapeText(track({ kind: "weekly", days_of_week: [1, 2, 3, 4, 5] }))).toBe("Weekdays");
    expect(shapeText(track({ kind: "weekly", times_per_week: 1 }))).toBe("Once a week");
    expect(shapeText(track({ kind: "weekly", times_per_week: 3, target_per_day: 2.5, unit: "km" }))).toBe("3 times a week, 2.5 km a day");
  });
});

describe("cellState", () => {
  const daily = track({ kind: "daily" });
  it("reads a daily track's days: kept, missed, open today, ahead, before the start", () => {
    expect(cellState(daily, "2026-12-01", { state: "kept", amount: null }, TODAY)).toBe("kept");
    expect(cellState(daily, "2026-12-01", undefined, TODAY)).toBe("missed");
    expect(cellState(daily, TODAY, undefined, TODAY)).toBe("open");
    expect(cellState(daily, "2026-12-04", undefined, TODAY)).toBe("ahead");
    expect(cellState(daily, "2026-11-15", { state: "kept", amount: null }, TODAY)).toBe("before");
  });

  it("with a daily count, the amount decides", () => {
    const counted = track({ kind: "daily", target_per_day: 8 });
    expect(cellState(counted, "2026-12-01", { state: null, amount: 8 }, TODAY)).toBe("kept");
    expect(cellState(counted, "2026-12-01", { state: null, amount: 5 }, TODAY)).toBe("missed");
  });

  it("an avoid day is kept unless slipped, today included", () => {
    const avoid = track({ kind: "avoid" });
    expect(cellState(avoid, TODAY, undefined, TODAY)).toBe("kept");
    expect(cellState(avoid, "2026-12-01", { state: "slipped", amount: null }, TODAY)).toBe("slipped");
  });

  it("a weekly track misses only its planned days; by count, no day is missed", () => {
    const set = track({ kind: "weekly", days_of_week: [1, 3, 5] });
    expect(cellState(set, "2026-11-30", undefined, TODAY)).toBe("missed");
    expect(cellState(set, "2026-12-01", undefined, TODAY)).toBe("rest");
    expect(cellState(set, "2026-12-01", { state: "kept", amount: null }, TODAY)).toBe("kept");
    const count = track({ kind: "weekly", times_per_week: 3 });
    expect(cellState(count, "2026-11-30", undefined, TODAY)).toBe("rest");
    expect(cellState(count, TODAY, undefined, TODAY)).toBe("open");
  });
});

describe("weekStrip", () => {
  it("is Monday to Sunday of the journal's week, with the planned days and today marked", () => {
    const gym = track({ kind: "weekly", days_of_week: [1, 3, 5] }, { last_14: last14({ "2026-11-30": { state: "kept" } }) });
    const strip = weekStrip(gym);
    expect(strip.map((day) => day.day)).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(strip.map((day) => day.letter).join("")).toBe("MTWTFSS");
    expect(strip.map((day) => day.planned)).toEqual([true, false, true, false, true, false, false]);
    expect(strip.map((day) => day.state)).toEqual(["kept", "rest", "missed", "rest", "ahead", "ahead", "ahead"]);
    expect(strip.find((day) => day.today)?.day).toBe(TODAY);
  });

  it("works from the journal's today, not this device's", () => {
    const sunday = track({ kind: "weekly", times_per_week: 2 }, { today: "2026-12-06" });
    expect(weekStrip(sunday)[0]!.day).toBe("2026-11-30");
    expect(weekStrip(sunday)[6]!.today).toBe(true);
  });
});

describe("recentStrip", () => {
  it("draws the last 14 days of a daily track from its stats", () => {
    const read = track({ kind: "daily", started_on: "2026-11-25" }, { last_14: last14({ "2026-12-02": { state: "kept" } }) });
    const strip = recentStrip(read);
    expect(strip).toHaveLength(14);
    expect(strip[0]).toEqual({ day: "2026-11-20", state: "before" });
    expect(strip.slice(-3).map((day) => day.state)).toEqual(["missed", "kept", "open"]);
  });
});

describe("monthGrid", () => {
  it("lays a month out in weeks from Monday, with the days around it empty", () => {
    const read = track({ kind: "daily", started_on: "2026-12-02" });
    const grid = monthGrid(read, "2026-12", marksOf([{ day: "2026-12-02", state: "kept", amount: null, note: null, source: "you", moment_id: null, moment: null }]));
    // 1 December 2026 is a Tuesday.
    expect(grid[0]![0]).toBeNull();
    expect(grid[0]![1]).toMatchObject({ day: "2026-12-01", number: 1, state: "before", markable: false });
    expect(grid[0]![2]).toMatchObject({ day: "2026-12-02", state: "kept", markable: true });
    expect(grid[0]![3]).toMatchObject({ day: TODAY, state: "open", today: true, markable: true });
    expect(grid[0]![4]).toMatchObject({ state: "ahead", markable: false });
    expect(grid.every((week) => week.length === 7)).toBe(true);
    expect(grid.flat().filter(Boolean)).toHaveLength(31);
    expect(grid.at(-1)!.at(-1)).toBeNull();
  });

  it("knows February and month arithmetic across a year", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2027-01", -1)).toBe("2026-12");
    const grid = monthGrid(track({ kind: "daily" }), "2027-02", new Map());
    expect(grid.flat().filter(Boolean)).toHaveLength(28);
    // 1 February 2027 is a Monday: no empty days before it.
    expect(grid[0]![0]!.day).toBe("2027-02-01");
  });
});

describe("sections and tally", () => {
  it("puts each track where it belongs, for the chosen group", () => {
    const list = [
      track({ id: 1, kind: "daily", group_id: 1 }, { today_state: "kept" }),
      track({ id: 2, kind: "avoid", group_id: 1 }),
      track({ id: 3, kind: "weekly", group_id: 2, days_of_week: [1] }, { due_today: false }),
      track({ id: 4, kind: "goal", group_id: 2 }, { due_today: false }),
      track({ id: 5, kind: "daily", status: "paused" }, { due_today: false }),
      track({ id: 6, kind: "daily", status: "done" }, { due_today: false }),
      track({ id: 7, kind: "daily", status: "archived" }, { due_today: false }),
    ];
    const all = sections(list, null);
    expect([all.today, all.later, all.goals, all.resting, all.archived].map((part) => part.map((item) => item.id))).toEqual([[1, 2], [3], [4], [5, 6], [7]]);
    expect(sections(list, 2).today).toEqual([]);
    // The avoid day is not over: kept means ticked.
    expect(tally(all.today)).toEqual({ kept: 1, due: 2 });
  });

  it("says where a track stands in one line", () => {
    expect(standingText(track({ kind: "daily" }, { current_streak: 12, best_streak: 19 }))).toBe("12 day streak");
    expect(standingText(track({ kind: "daily" }, { current_streak: 0, best_streak: 0 }))).toBe("No streak yet");
    // An avoid track counts its run (today included), the same count best_run is in.
    expect(standingText(track({ kind: "avoid", started_on: "2026-11-01" }, { current_run: 23, days_since_slip: 23, best_run: 30, slips_last_30: 1 }))).toBe("23 days without a slip");
    // Started today: one day, not "0 days since the start".
    expect(standingText(track({ kind: "avoid", started_on: TODAY }, { current_run: 1, days_since_slip: 0, best_run: 1, slips_last_30: 0 }))).toBe("1 day without a slip");
    expect(standingText(track({ kind: "avoid" }, { current_run: 0, days_since_slip: 0, best_run: 4, slips_last_30: 1, today_state: "slipped" }))).toBe("0 days without a slip");
    expect(standingText(track({ kind: "weekly", times_per_week: 3 }, { week_count: 1, week_target: 3 }))).toBe("This week 1 of 3");
    expect(standingText(track({ kind: "goal" }, { steps_done: 4, steps_total: 9 }))).toBe("4 of 9 steps");
  });
});

describe("small words", () => {
  it("days left, and typed amounts", () => {
    expect([daysLeftText(130), daysLeftText(1), daysLeftText(0), daysLeftText(-2), daysLeftText(null)]).toEqual(["130 days left", "1 day left", "Due today", "2 days past", null]);
    expect([parseAmount("8"), parseAmount(" 2,5 "), parseAmount("0"), parseAmount("-1"), parseAmount("lots"), parseAmount("")]).toEqual([8, 2.5, 0, null, null, null]);
  });
});
