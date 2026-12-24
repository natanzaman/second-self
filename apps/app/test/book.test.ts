import { describe, expect, it } from "vitest";
import { bookPath, rangeFor } from "../src/lib/book";

const days = { from: "2026-03-01", to: "2026-04-02" };

describe("the days of a book", () => {
  it("are whole years, or the two chosen", () => {
    expect(rangeFor("this", "2026-12-24", days)).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(rangeFor("last", "2026-01-01", days)).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    expect(rangeFor("days", "2026-12-24", days)).toEqual(days);
    expect(rangeFor("days", "2026-12-24", { from: "2026-03-01", to: "2026-03-01" })).toEqual({ from: "2026-03-01", to: "2026-03-01" });
  });

  it("are none when the first comes after the last", () => {
    expect(rangeFor("days", "2026-12-24", { from: "2026-04-02", to: "2026-03-01" })).toBeNull();
  });

  it("go into the address", () => {
    expect(bookPath(days)).toBe("/api/book?from=2026-03-01&to=2026-04-02");
  });
});
