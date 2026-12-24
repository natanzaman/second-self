import type { EntryChanges, Suggestion } from "@second-self/shared";
import { describe, expect, it } from "vitest";
import { today, toISODate } from "../src/lib/dates";
import { checkQuestion, dayWords, replaceCheck, tickLine, worthShowing } from "../src/lib/entryChanges";

const yesterday = toISODate(new Date(Date.now() - 86_400_000));

describe("what an entry changed, in words", () => {
  it("names the day plainly", () => {
    expect(dayWords(today())).toBe("today");
    expect(dayWords(yesterday)).toBe("yesterday");
    expect(dayWords("2026-11-30")).toMatch(/^on Monday /); // the rest in the device's own words
  });

  it("says what was ticked or closed", () => {
    expect(tickLine({ kind: "track_day", title: "Gym", day: yesterday, state: "kept", amount: null })).toBe("Marked Gym yesterday");
    expect(tickLine({ kind: "track_day", title: "Read", day: today(), state: null, amount: 20 })).toBe("Marked Read today (20)");
    expect(tickLine({ kind: "task", title: "Email the landlord", day: null, state: null, amount: null })).toBe("Closed the task “Email the landlord”");
  });

  it("asks a done check as a question", () => {
    expect(checkQuestion({ target: "track", target_id: 1, target_title: "Gym", day: yesterday })).toBe("Mark Gym for yesterday?");
    expect(checkQuestion({ target: "track", target_id: 1, target_title: "Coffee after 2", day: today(), state: "slipped" })).toBe("Mark a slip on Coffee after 2 for today?");
    expect(checkQuestion({ target: "event", target_id: 3, target_title: "Go for a run" })).toBe("Mark “Go for a run” done?");
  });

  it("shows the sheet only when something stands or waits", () => {
    const tick = { kind: "task" as const, id: 1, track_id: null, day: null, title: "x", state: null, amount: null, quote: null, undone: false };
    expect(worthShowing(null)).toBe(false);
    expect(worthShowing({ ticks: [], checks: [] })).toBe(false);
    expect(worthShowing({ ticks: [{ ...tick, undone: true }], checks: [] })).toBe(false);
    expect(worthShowing({ ticks: [tick], checks: [] })).toBe(true);
  });

  it("keeps the first answer when a second done check is answered right after", () => {
    const check = (id: number, status: Suggestion["status"]) => ({ id, status }) as Suggestion;
    const updates = [check(1, "accepted"), check(2, "dismissed")].map((next) => (current: EntryChanges) => replaceCheck(current, next));
    const after = updates.reduce<EntryChanges>((current, update) => update(current), { ticks: [], checks: [check(1, "pending"), check(2, "pending"), check(3, "pending")] });
    expect(after.checks.map((row) => row.status)).toEqual(["accepted", "dismissed", "pending"]);
  });

  it("leaves another entry's checks alone when a late answer comes back", () => {
    const other = { ticks: [], checks: [{ id: 9, status: "pending" } as Suggestion] };
    expect(replaceCheck(other, { id: 1, status: "accepted" } as Suggestion)).toEqual(other);
  });
});
