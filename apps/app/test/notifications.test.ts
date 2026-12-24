import type { Track, TrackStats } from "@second-self/shared";
import { describe, expect, it } from "vitest";
import { plannedNudges, tapTarget } from "../src/lib/notifications";

describe("where a tapped notification leads", () => {
  it("a track nudge pushed from the server: expo-notifications gives only userInfo.body as data", () => {
    // What the phone sees for { aps, body: { track_id, url } }: data is the body.
    expect(tapTarget({ track_id: 3, url: "/tracks/3" }, { aps: { alert: "Read" }, body: { track_id: 3, url: "/tracks/3" } })).toBe("/tracks/3");
  });

  it("falls back to the push's full payload when data is empty", () => {
    expect(tapTarget({}, { aps: { alert: "Read" }, body: { track_id: 4 } })).toBe("/tracks/4");
    expect(tapTarget(undefined, { aps: { alert: "Read" }, track_id: 5 })).toBe("/tracks/5");
  });

  it("a local nudge carries its data itself; a reminder or anything else opens Today", () => {
    expect(tapTarget({ track_id: 6, at: "2026-12-03T08:00:00.000Z" }, undefined)).toBe("/tracks/6");
    expect(tapTarget({ reminder_id: 12 }, { body: { reminder_id: 12 } })).toBe("/today");
    expect(tapTarget(null, null)).toBe("/today");
    expect(tapTarget({ track_id: "7" }, undefined)).toBe("/today");
  });
});

// Thursday 3 December 2026, 07:00 on the phone's clock.
const TODAY = "2026-12-03";
const NOW = new Date(2026, 11, 3, 7, 0);
const at = (day: string, time: string) => {
  const [y, m, d] = day.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return new Date(y!, m! - 1, d!, hh!, mm!);
};

function track(values: Partial<Track> & Pick<Track, "kind">, stats: Partial<TrackStats> = {}): Track {
  return {
    id: 1,
    title: "Read 10 pages",
    group_id: null,
    notes: null,
    started_on: "2026-11-16",
    status: "active",
    nudge_time: "08:00",
    target_per_day: null,
    unit: null,
    days_of_week: null,
    times_per_week: null,
    target_date: null,
    core_memory_id: null,
    origin: null,
    created_at: "2026-11-16T08:00:00.000Z",
    updated_at: "2026-11-16T08:00:00.000Z",
    ...values,
    stats: { kind: values.kind, today: TODAY, due_today: true, today_state: null, today_amount: null, last_14: [], week_count: 0, week_target: 3, ...stats } as unknown as TrackStats,
  } as Track;
}

describe("track nudges the phone sets for itself", () => {
  it("a daily track: today while it is due and not kept, then each day of the week ahead", () => {
    const nudges = plannedNudges([track({ kind: "daily" })], NOW);
    expect(nudges.map((nudge) => nudge.day)).toEqual(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]);
    expect(nudges[0]).toMatchObject({ identifier: "track-1-2026-12-03", track_id: 1, title: "Read 10 pages", at: at(TODAY, "08:00") });
  });

  it("carries the track's cue, to show under its title, and nothing when it has none", () => {
    expect(plannedNudges([track({ kind: "daily", cue: "after my morning coffee" })], NOW)[0]?.cue).toBe("after my morning coffee");
    expect(plannedNudges([track({ kind: "daily" })], NOW)[0]?.cue).toBeNull();
  });

  it("not today once kept, nor once the time has passed", () => {
    expect(plannedNudges([track({ kind: "daily" }, { today_state: "kept" })], NOW)[0]?.day).toBe("2026-12-04");
    expect(plannedNudges([track({ kind: "daily", nudge_time: "06:30" })], NOW)[0]?.day).toBe("2026-12-04");
  });

  it("a weekly track on set days: only those days; not today when today is not one", () => {
    // Monday and Friday; today is a Thursday the server says is not due.
    const nudges = plannedNudges([track({ kind: "weekly", days_of_week: [1, 5] }, { due_today: false })], NOW);
    expect(nudges.map((nudge) => nudge.day)).toEqual(["2026-12-04", "2026-12-07"]);
  });

  it("a weekly count: the rest of this week while short of it, and next week", () => {
    expect(plannedNudges([track({ kind: "weekly", times_per_week: 3 }, { week_count: 1, week_target: 3 })], NOW).map((n) => n.day)).toEqual(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]);
    // Reached this week: nothing more until Monday.
    expect(plannedNudges([track({ kind: "weekly", times_per_week: 3 }, { week_count: 3, week_target: 3, due_today: false })], NOW).map((n) => n.day)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09"]);
  });

  it("never for avoid tracks, goals, paused tracks or ones with no time; and not before the start", () => {
    const none = [
      track({ kind: "avoid" }),
      track({ kind: "goal" }),
      track({ kind: "daily", status: "paused" }),
      track({ kind: "daily", nudge_time: null }),
    ];
    expect(plannedNudges(none, NOW)).toEqual([]);
    expect(plannedNudges([track({ kind: "daily", started_on: "2026-12-08" }, { due_today: false })], NOW).map((n) => n.day)).toEqual(["2026-12-08", "2026-12-09"]);
  });

  it("days count from the journal's today, not the phone's", () => {
    // Just after midnight on the phone, the server still on the 2nd: the 2nd's 23:30 has passed, the 3rd is next.
    const late = plannedNudges([track({ kind: "daily", nudge_time: "23:30" }, { today: "2026-12-02" })], new Date(2026, 11, 3, 0, 5));
    expect(late[0]?.day).toBe("2026-12-03");
  });
});
