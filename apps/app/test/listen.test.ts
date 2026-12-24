import type { ListenItem, ListenPassage } from "@second-self/shared";
import { describe, expect, it } from "vitest";
import { currentPassage, ended, inWords, joined, listenPath, moved, needsMore, next, previous, rangeFor, resumed, START, summary, worthAnother, type Now } from "../src/lib/listen";

const days = { from: "2026-04-01", to: "2026-05-31" };
const at = (more: Partial<Now>): Now => ({ ...START, ...more });

describe("what to hear", () => {
  it("works out the days", () => {
    expect(rangeFor("month", "2026-03-15", days, null)).toEqual({ from: "2026-03-01", to: "2026-03-15" });
    expect(rangeFor("lastMonth", "2026-03-31", days, null)).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(rangeFor("lastMonth", "2026-01-31", days, null)).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(rangeFor("year", "2026-03-15", days, null)).toEqual({ from: "2026-01-01", to: "2026-03-15" });
    expect(rangeFor("days", "2026-03-15", days, null)).toEqual(days);
  });

  it("takes a chapter's days, up to today while it goes on", () => {
    expect(rangeFor("chapter", "2026-03-15", days, { starts_on: "2025-02-01", ends_on: "2025-06-01" })).toEqual({ from: "2025-02-01", to: "2025-06-01" });
    expect(rangeFor("chapter", "2026-03-15", days, { starts_on: "2025-02-01", ends_on: null })).toEqual({ from: "2025-02-01", to: "2026-03-15" });
  });

  it("has no days when they are out of order, not begun, or no chapter is chosen", () => {
    expect(rangeFor("days", "2026-03-15", { from: "2026-02-02", to: "2026-02-01" }, null)).toBeNull();
    expect(rangeFor("chapter", "2026-03-15", days, { starts_on: "2026-04-01", ends_on: null })).toBeNull();
    expect(rangeFor("chapter", "2026-03-15", days, null)).toBeNull();
  });

  it("asks for one page after another", () => {
    expect(listenPath(days)).toBe("/api/listen?from=2026-04-01&to=2026-05-31");
    expect(listenPath(days, "2026-04-03_1_0_2")).toBe("/api/listen?from=2026-04-01&to=2026-05-31&cursor=2026-04-03_1_0_2");
    const item = (input_id: number) => ({ input_id }) as ListenItem;
    expect(joined([item(1), item(2)], [item(2), item(3)]).map((one) => one.input_id)).toEqual([1, 2, 3]);
  });

  it("says how many and how long in plain words", () => {
    expect([1000, 35_400, 59_700, 61_000, 3_600_000, 4_320_000, 7_260_000].map(inWords)).toEqual(["1 second", "35 seconds", "1 minute", "1 minute", "1 hour", "1 hour 12 minutes", "2 hours 1 minute"]);
    expect(summary(12, 48 * 60_000)).toBe("12 recordings, 48 minutes");
    expect(summary(1, 0)).toBe("1 recording");
  });
});

describe("the queue", () => {
  it("goes to the next from its start, playing or not as it was, and stops at the last", () => {
    expect(next(at({ index: 0, at: 900, playing: true }), 2)).toEqual(at({ index: 1, playing: true }));
    expect(next(at({ index: 0, at: 900 }), 2)).toEqual(at({ index: 1 }));
    const last = at({ index: 1, at: 900, playing: true });
    expect(next(last, 2)).toBe(last);
  });

  it("previous starts this one again, and goes back when it has barely begun", () => {
    expect(previous(at({ index: 2, at: 8000, playing: true }))).toEqual(at({ index: 2, playing: true }));
    expect(previous(at({ index: 2, at: 2000 }))).toEqual(at({ index: 1 }));
    expect(previous(at({ index: 0, at: 2000 }))).toEqual(at({ index: 0 }));
    expect(previous(at({ index: 1, playing: true, between: true }))).toEqual(at({ index: 0, playing: true }));
  });

  it("lines up the next when one ends, and is over after the last", () => {
    expect(ended(at({ index: 0, at: 5000, playing: true }), 2)).toEqual(at({ index: 1, playing: true, between: true }));
    expect(ended(at({ index: 1, at: 5000, playing: true }), 2)).toEqual(at({ index: 1, at: 5000, over: true }));
  });

  it("plays on from where it was, or from the first once it is over", () => {
    expect(resumed(at({ index: 1, at: 700 }))).toEqual(at({ index: 1, at: 700, playing: true }));
    expect(resumed(at({ index: 4, at: 5000, over: true }))).toEqual(at({ index: 0, playing: true }));
  });

  it("jumps inside the recording and never past either end", () => {
    expect(moved(at({ at: 9000 }), 9000 - 15_000, 20_000).at).toBe(0);
    expect(moved(at({ at: 9000 }), 25_000, 20_000).at).toBe(20_000);
    expect(moved(at({ at: 9000 }), 25_000, null).at).toBe(25_000);
    expect(moved(at({ index: 3, at: 9000, over: true }), 100, 20_000)).toEqual(at({ index: 3, at: 100 }));
  });

  it("fetches the next page a little before it is needed", () => {
    expect(needsMore(24, 30, "more")).toBe(false);
    expect(needsMore(25, 30, "more")).toBe(true);
    expect(needsMore(29, 30, null)).toBe(false);
  });

  it("tries a new link once for each place it fails", () => {
    expect(worthAnother(null, 0)).toBe(true);
    expect(worthAnother(0, 200)).toBe(false);
    expect(worthAnother(0, 300_000)).toBe(true);
  });
});

describe("the words being said", () => {
  const words = (...starts: (number | null)[]): ListenPassage[] => starts.map((start_ms) => ({ start_ms, text: "words" }));

  it("are the last that have started", () => {
    const passages = words(400, 2500, 6000);
    expect([0, 400, 2499, 2500, 99_000].map((ms) => currentPassage(passages, ms))).toEqual([0, 0, 0, 1, 2]);
  });

  it("skip those with no time, and are none when there are no times", () => {
    expect(currentPassage(words(null, 100, null, 900), 500)).toBe(1);
    expect(currentPassage(words(null, null), 500)).toBeNull();
    expect(currentPassage([], 500)).toBeNull();
  });

  it("take the first of several with one time", () => {
    expect(currentPassage(words(0, 0, 0, 5000), 1000)).toBe(0);
  });
});
