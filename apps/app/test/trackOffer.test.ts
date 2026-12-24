import type { Track } from "@second-self/shared";
import { trackShapeProblems } from "@second-self/shared/values";
import { describe, expect, it } from "vitest";
import { offerChanges, offerHeadline, offerProblem, offerState, offerStateFromTrack, offerText, problemShown } from "../src/lib/trackOffer";

const daily = { title: "Read 10 pages", track_kind: "daily" as const, days_of_week: null, times_per_week: null, nudge_time: "22:00", group_id: null, started_on: "2026-12-01" };

describe("the offer to start a track", () => {
  it("starts from what the journal proposed", () => {
    expect(offerState(daily, "Read 10 pages")).toEqual({ title: "Read 10 pages", kind: "daily", byDays: true, days: [1, 3, 5], times: 3, group: null, nudge: "22:00" });
    expect(offerState({ ...daily, track_kind: "weekly", days_of_week: [4, 1] }, "Gym")).toMatchObject({ kind: "weekly", byDays: true, days: [1, 4] });
    expect(offerState({ ...daily, track_kind: "weekly", times_per_week: 2 }, "Swim")).toMatchObject({ kind: "weekly", byDays: false, times: 2 });
  });

  it("sends the whole shape, which the shared rules accept, and never a nudge for a stop", () => {
    const state = offerState(daily, "Read 10 pages");
    expect(offerChanges(state)).toEqual({ title: "Read 10 pages", track_kind: "daily", days_of_week: null, times_per_week: null, group_id: null, nudge_time: "22:00" });
    const days = offerChanges({ ...state, kind: "weekly", days: [5, 2], group: 4 });
    expect(days).toMatchObject({ track_kind: "weekly", days_of_week: [2, 5], times_per_week: null, group_id: 4 });
    const count = offerChanges({ ...state, kind: "weekly", byDays: false, times: 4 });
    expect(count).toMatchObject({ days_of_week: null, times_per_week: 4 });
    const stop = offerChanges({ ...state, kind: "avoid" });
    expect(stop).toMatchObject({ track_kind: "avoid", days_of_week: null, times_per_week: null, nudge_time: null });
    const problems = (changes: ReturnType<typeof offerChanges>) => trackShapeProblems(changes.track_kind!, { days_of_week: changes.days_of_week as never, times_per_week: changes.times_per_week });
    for (const changes of [offerChanges(state), days, count, stop]) expect(problems(changes)).toEqual([]);
    // A weekly shape with no days is refused by the same rules the journal holds.
    expect(trackShapeProblems("weekly", { days_of_week: null, times_per_week: null })).not.toEqual([]);
  });

  it("says what is missing", () => {
    const state = offerState(daily, "Read 10 pages");
    expect(offerProblem(state)).toBeNull();
    expect(offerProblem({ ...state, title: "  " })).toBe("Say what to track.");
    expect(offerProblem({ ...state, kind: "weekly", days: [] })).toBe("Choose at least one day.");
    expect(offerProblem({ ...state, kind: "weekly", byDays: false, days: [] })).toBeNull();
  });

  it("says the offer in a line", () => {
    const state = offerState(daily, "Read 10 pages");
    expect(offerHeadline(state)).toBe("Read 10 pages, every day");
    expect(offerHeadline({ ...state, kind: "weekly", days: [1, 4] })).toBe("Read 10 pages, Mon, Thu");
    expect(offerHeadline({ ...state, kind: "weekly", days: [1, 2, 3, 4, 5] })).toBe("Read 10 pages, weekdays");
    expect(offerHeadline({ ...state, kind: "weekly", byDays: false, times: 3 })).toBe("Read 10 pages, 3 times a week");
    expect(offerHeadline({ ...state, kind: "weekly", byDays: false, times: 2 })).toBe("Read 10 pages, twice a week");
    expect(offerHeadline({ ...state, kind: "avoid", title: "Scrolling after midnight" })).toBe("Stop doing: Scrolling after midnight");
    expect(offerText(daily)).toBe("Every day, nudged at 22:00");
    expect(offerText({ ...daily, track_kind: "avoid" })).toBe("Stop doing");
  });

  it("shows why it can't start, even when the title was cleared", () => {
    const state = offerState(daily, "Read 10 pages");
    expect(problemShown({ ...state, title: "" })).toBe("Say what to track.");
    expect(problemShown(state)).toBeNull();
  });

  it("starts again from the track made before, whose shape stays as it was made", () => {
    const track = { id: 9, kind: "weekly", title: "Gym, renamed", group_id: 3, nudge_time: "07:30", days_of_week: [2, 4], times_per_week: null } as unknown as Track;
    expect(offerStateFromTrack(track)).toEqual({ title: "Gym, renamed", kind: "weekly", byDays: true, days: [2, 4], times: 3, group: 3, nudge: "07:30" });
    const count = { ...track, days_of_week: null, times_per_week: 2 } as Track;
    expect(offerStateFromTrack(count)).toMatchObject({ byDays: false, times: 2, days: [1, 3, 5] });
  });
});
