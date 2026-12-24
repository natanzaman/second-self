import type { WallItem } from "@second-self/shared";
import { describe, expect, it } from "vitest";
import { byMonth, columnsFor, isNear, joined, tileLabel } from "../src/lib/wall";

const item = (input_id: number, occurred_on: string, more: Partial<WallItem> = {}): WallItem => ({
  input_id,
  kind: "image",
  duration_ms: null,
  entry: { id: input_id, kind: "photo", occurred_on, preview: null },
  ...more,
});

describe("the wall's months", () => {
  it("groups tiles by month without changing their order", () => {
    const months = byMonth([item(5, "2026-03-31"), item(4, "2026-03-01"), item(3, "2026-02-28"), item(2, "2025-02-28")]);
    expect(months.map((month) => [month.month, month.items.map((one) => one.input_id)])).toEqual([
      ["2026-03", [5, 4]],
      ["2026-02", [3]],
      ["2025-02", [2]],
    ]);
    expect(months[0].title).toBe(new Date(2026, 2, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" }));
    expect(byMonth([])).toEqual([]);
  });

  it("joins another page once, though a tile moved between them", () => {
    const first = [item(3, "2026-03-03"), item(2, "2026-03-02")];
    expect(joined(first, [item(2, "2026-03-01"), item(1, "2026-03-01")]).map((one) => one.input_id)).toEqual([3, 2, 1]);
  });
});

describe("the grid", () => {
  it("has three across a phone and more with room", () => {
    expect([280, 350, 640, 1000, 3000].map(columnsFor)).toEqual([3, 3, 4, 6, 6]);
  });

  it("loads what is on the screen or within one screen of it", () => {
    expect(isNear(100, 150, 800)).toBe(true);
    expect(isNear(1599, 150, 800)).toBe(true);
    expect(isNear(1601, 150, 800)).toBe(false);
    expect(isNear(-900, 150, 800)).toBe(true);
    expect(isNear(-951, 150, 800)).toBe(false);
  });

  it("does not load a tile that has no size, as on a screen that is hidden", () => {
    expect(isNear(0, 0, 800)).toBe(false);
  });
});

describe("a tile said aloud", () => {
  const day = new Date(2020, 2, 3).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  it("is what it is, its day and how it begins", () => {
    expect(tileLabel(item(1, "2020-03-03"))).toBe(`Page, ${day}`);
    expect(tileLabel(item(1, "2020-03-03", { kind: "video", duration_ms: 65_000, entry: { id: 1, kind: "video", occurred_on: "2020-03-03", preview: "Milk" } }))).toBe(`Film, 1:05, ${day}. Milk`);
    expect(tileLabel(item(1, "2020-03-03", { photo: true }))).toBe(`Photo, ${day}`);
  });
});
