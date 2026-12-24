import type { Chapter } from "@second-self/shared";
import { describe, expect, it } from "vitest";
import { byDay, entriesText, lengthText, lifeLine, spanText, totalsText, whenText } from "../src/lib/chapters";

const TODAY = "2026-12-24";
let next = 0;
const chapter = (title: string, starts_on: string, ends_on: string | null = null): Chapter => ({ id: ++next, title, note: null, starts_on, ends_on, archived: false, entries: 0 });
/** Latest start first, as the journal sends them. */
const drawn = (...chapters: Chapter[]) =>
  lifeLine([...chapters].sort((a, b) => (a.starts_on < b.starts_on ? 1 : a.starts_on > b.starts_on ? -1 : b.id - a.id)), TODAY).rows.map((row) => [row.chapter?.title ?? "today", row.lane, row.on, row.through]);

describe("the line of life", () => {
  it("keeps chapters that follow each other in one lane, and breaks the line between them", () => {
    expect(drawn(chapter("A", "2020-01-01", "2020-12-31"), chapter("B", "2021-01-01", "2021-12-31"))).toEqual([
      ["today", null, false, []],
      ["B", 0, false, []],
      ["A", 0, false, []],
    ]);
  });

  it("sets overlapping ones side by side, the longer line passing the later chapter", () => {
    expect(drawn(chapter("Long", "2020-01-01"), chapter("Inside", "2021-01-01", "2021-02-01"), chapter("Later", "2022-01-01", "2022-02-01"))).toEqual([
      ["today", null, false, [0]],
      ["Later", 1, false, [0]],
      ["Inside", 1, false, [0]],
      ["Long", 0, true, []],
    ]);
  });

  it("counts a shared day as an overlap, and the day after as none", () => {
    const lanes = (start: string) => drawn(chapter("A", "2020-01-01", "2020-06-01"), chapter("B", start, "2020-07-01")).map((row) => row[1]);
    expect(lanes("2020-06-01")).toEqual([null, 1, 0]);
    expect(lanes("2020-06-02")).toEqual([null, 0, 0]);
  });

  it("puts today below a chapter still to come, and joins what is going on to it", () => {
    expect(drawn(chapter("Now", "2026-01-01", "2027-06-01"), chapter("Next", "2027-01-01"))).toEqual([
      ["Next", 1, false, [0]],
      ["today", null, false, [0]],
      ["Now", 0, true, []],
    ]);
  });

  it("two starting the same day take a lane each, and a crowd shares the last", () => {
    const { rows, lanes } = lifeLine(Array.from({ length: 6 }, (_, index) => ({ ...chapter(`C${index}`, "2020-01-01"), id: 100 - index })), TODAY);
    expect(lanes).toBe(4);
    expect(rows.slice(1).map((row) => row.lane)).toEqual([3, 3, 3, 2, 1, 0]);
    expect(rows[0].through).toEqual([0, 1, 2, 3]);
  });

  it("is empty with no chapters", () => {
    expect(lifeLine([], TODAY)).toEqual({ rows: [], lanes: 0 });
  });
});

describe("how long", () => {
  it("counts both ends, in the largest plain unit", () => {
    const cases: [string, string | null, string][] = [
      ["2026-01-01", "2026-01-01", "1 day"],
      ["2026-01-01", "2026-01-13", "13 days"],
      ["2026-01-01", "2026-01-14", "2 weeks"],
      ["2026-01-01", "2026-01-30", "4 weeks"],
      ["2026-01-01", "2026-01-31", "1 month"],
      ["2026-02-01", "2026-02-28", "1 month"],
      ["2026-01-31", "2026-02-28", "1 month"],
      ["2026-01-01", "2026-11-30", "11 months"],
      ["2024-01-01", "2024-12-31", "1 year"],
      ["2024-01-01", "2025-01-31", "1 year, 1 month"],
      ["2020-03-15", "2023-08-14", "3 years, 5 months"],
      ["2026-12-01", null, "3 weeks so far"],
      ["2026-12-24", null, "1 day so far"],
    ];
    for (const [from, to, text] of cases) expect([from, to, lengthText(from, to, TODAY)]).toEqual([from, to, text]);
  });

  it("has no length for an open chapter still to come", () => {
    expect(lengthText("2027-01-01", null, TODAY)).toBeNull();
  });
});

describe("wording", () => {
  it("says the span once for one day, and since when for an open one", () => {
    expect(spanText("2026-01-05", "2026-01-05", TODAY)).not.toContain(" to ");
    expect(spanText("2024-01-05", "2026-02-05", TODAY)).toMatch(/2024.* to .*2026/);
    expect(spanText("2024-01-05", null, TODAY)).toMatch(/^Since .*2024/);
    expect(spanText("2027-01-05", null, TODAY)).toMatch(/^From .*2027/);
  });

  it("joins the span and the length", () => {
    // The length holds together when the line has to break.
    expect(whenText(chapter("A", "2024-01-01", "2025-02-28"), TODAY)).toMatch(/2025, 1\u00a0year,\u00a02\u00a0months$/);
    expect(whenText(chapter("A", "2027-01-01"), TODAY)).toMatch(/2027$/);
  });

  it("counts in words, one of a thing being one", () => {
    expect(entriesText(0)).toBe("No entries");
    expect(entriesText(1)).toBe("1 entry");
    expect(totalsText({ entries: 214, days: 96, words: 48120 })).toBe(`214 entries over 96 days, ${(48120).toLocaleString()} words`);
    expect(totalsText({ entries: 1, days: 1, words: 0 })).toBe("1 entry on 1 day");
    expect(totalsText({ entries: 2, days: 1, words: 1 })).toBe("2 entries on 1 day, 1 word");
    expect(totalsText({ entries: 0, days: 0, words: 0 })).toBe("No entries on these days yet.");
  });

  it("groups entries under their day, in the order given", () => {
    const on = (id: number, occurred_on: string) => ({ id, occurred_on });
    expect(byDay([on(1, "2024-01-01"), on(2, "2024-01-01"), on(3, "2024-01-03")])).toEqual([
      { date: "2024-01-01", entries: [on(1, "2024-01-01"), on(2, "2024-01-01")] },
      { date: "2024-01-03", entries: [on(3, "2024-01-03")] },
    ]);
  });
});

describe("adding a later page", () => {
  it("keeps each entry once when the same page arrives twice", async () => {
    const { addLater } = await import("../src/lib/chapters");
    const once = addLater([{ id: 1 }], [{ id: 2 }, { id: 3 }]);
    expect(addLater(once, [{ id: 2 }, { id: 3 }, { id: 4 }])).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
  });
});
