import type { LookBackDay, LookBackSpan } from "@second-self/shared";
import { describe, expect, it } from "vitest";
import { dayLabel, monthCells, monthsOf, nearYears, spanText, strengths, summaryText } from "../src/lib/lookBack";

const day = (date: string, words = 10, entries = 1): LookBackDay => ({ date, entries, words });
const byDate = (days: LookBackDay[]) => new Map(days.map((one) => [one.date, one]));

describe("month cells", () => {
  it("lays a month out in weeks from Monday, with nothing outside it", () => {
    // 1 November 2026 is a Sunday.
    const weeks = monthCells("2026-11", "2026-12-24", new Map(), new Map());
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks).toHaveLength(6);
    expect(weeks[0].map((cell) => cell?.date ?? null)).toEqual([null, null, null, null, null, null, "2026-11-01"]);
    expect(weeks[5].map((cell) => cell?.date ?? null)).toEqual(["2026-11-30", null, null, null, null, null, null]);
    expect(weeks.flat().filter(Boolean)).toHaveLength(30);
  });

  it("knows a leap February", () => {
    const last = (month: string) => monthCells(month, "2030-01-01", new Map(), new Map()).flat().filter(Boolean).at(-1)?.date;
    expect(last("2028-02")).toBe("2028-02-29");
    expect(last("2027-02")).toBe("2027-02-28");
  });

  it("tells days with entries, empty days, today and days to come apart", () => {
    const days = [day("2026-12-02"), day("2026-12-26")];
    const cells = monthCells("2026-12", "2026-12-24", byDate(days), new Map([["2026-12-02", 3]])).flat();
    const at = (date: string) => cells.find((cell) => cell?.date === date);
    expect(at("2026-12-02")).toMatchObject({ state: "entries", level: 3, today: false, day: days[0] });
    expect(at("2026-12-03")).toMatchObject({ state: "empty", level: 0, day: null });
    expect(at("2026-12-24")).toMatchObject({ state: "empty", today: true });
    // A day still to come stays blank, whatever is dated on it.
    expect(at("2026-12-26")).toMatchObject({ state: "future", level: 0, today: false, day: null });
  });

  it("gives a year its twelve months", () => {
    expect(monthsOf(2026)).toHaveLength(12);
    expect(monthsOf(2026)[0]).toBe("2026-01");
    expect(monthsOf(2026)[11]).toBe("2026-12");
  });
});

describe("strengths", () => {
  const levels = (...words: number[]) => {
    const days = words.map((count, index) => day(`2026-01-${String(index + 1).padStart(2, "0")}`, count));
    const result = strengths(days);
    return days.map((one) => result.get(one.date));
  };

  it("splits the year's days into quarters by their words, whatever their order", () => {
    expect(levels(10, 20, 30, 40)).toEqual([1, 2, 3, 4]);
    expect(levels(800, 5, 70, 6, 60, 900, 300, 200)).toEqual([4, 1, 2, 1, 2, 4, 3, 3]);
  });

  it("is not thrown by one enormous day", () => {
    expect(levels(10, 20, 30, 50_000)).toEqual([1, 2, 3, 4]);
  });

  it("gives equal days the same middling strength, one day alone too", () => {
    expect(levels(50)).toEqual([3]);
    expect(levels(50, 50, 50)).toEqual([3, 3, 3]);
  });

  it("gives a day with no words yet the faintest, and leaves it out of the quarters", () => {
    expect(levels(0)).toEqual([1]);
    expect(levels(0, 0, 10, 20, 30, 40)).toEqual([1, 1, 1, 2, 3, 4]);
  });

  it("has nothing for no days", () => {
    expect(strengths([]).size).toBe(0);
  });
});

describe("wording", () => {
  it("says a span the way people do", () => {
    const text = (unit: LookBackSpan["unit"], count: number) => spanText({ unit, count });
    expect(text("week", 1)).toBe("One week ago");
    expect(text("month", 1)).toBe("One month ago");
    expect(text("month", 3)).toBe("3 months ago");
    expect(text("month", 6)).toBe("6 months ago");
    expect(text("year", 1)).toBe("One year ago");
    expect(text("year", 2)).toBe("2 years ago");
  });

  it("sums a year up, singular and plural", () => {
    expect(summaryText([day("2026-01-01", 1)])).toBe("1 day, 1 word");
    expect(summaryText([day("2026-01-01", 18_000), day("2026-01-02", 300)])).toBe(`2 days, ${(18_300).toLocaleString()} words`);
    // Still being read: no count rather than a nought.
    expect(summaryText([day("2026-01-01", 0)])).toBe("1 day");
    expect(summaryText([])).toBe("Nothing here yet.");
  });

  it("names a day for a screen reader", () => {
    expect(dayLabel(day("2026-11-12", 340, 2))).toMatch(/^(12 November|November 12), 2 entries, 340 words$/);
    expect(dayLabel(day("2026-11-12", 1, 1))).toMatch(/, 1 entry, 1 word$/);
    expect(dayLabel(day("2026-11-12", 0, 1))).toMatch(/, 1 entry$/);
  });
});

describe("the years either side", () => {
  it("steps over years with nothing in them", () => {
    expect(nearYears([2026, 2023, 2020], 2023, 2026)).toEqual({ previous: 2020, next: 2026 });
    expect(nearYears([2026, 2023], 2026, 2026)).toEqual({ previous: 2023, next: null });
  });

  it("can always come back to this year, even when it is still empty", () => {
    expect(nearYears([2023], 2023, 2026)).toEqual({ previous: null, next: 2026 });
    expect(nearYears([2023], 2026, 2026)).toEqual({ previous: 2023, next: null });
  });

  it("leaves out years before 1900, which the journal does not show", () => {
    expect(nearYears([2026, 1900, 1899, 1026], 2026, 2026)).toEqual({ previous: 1900, next: null });
    expect(nearYears([1900, 1899], 1900, 2026)).toEqual({ previous: null, next: 2026 });
  });

  it("goes nowhere past this year or with no other", () => {
    expect(nearYears([2027, 2026], 2026, 2026)).toEqual({ previous: null, next: null });
    expect(nearYears([], 2026, 2026)).toEqual({ previous: null, next: null });
  });
});

describe("where Look back is lit in the navigation", () => {
  it("covers the screens reached from it and nothing else", async () => {
    const { inLookBack } = await import("../src/lib/lookBack");
    for (const path of ["/look-back", "/letters", "/letters/new", "/chapters/4", "/decisions/2", "/wall", "/book", "/listen"]) expect(inLookBack(path), path).toBe(true);
    for (const path of ["/", "/timeline", "/search", "/bookmarks", "/people/3"]) expect(inLookBack(path), path).toBe(false);
  });
});
