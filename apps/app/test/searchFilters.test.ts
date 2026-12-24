import { describe, expect, it } from "vitest";
import { NO_FILTERS, addressKey, addressMoved, addressOf, anyFilter, filterSummary, filtersFrom, searchPath, statusText, type SearchFilters } from "../src/lib/searchFilters";
import { dayAndMonth } from "../src/lib/dates";

const TODAY = "2026-12-24";
const filters = (changes: Partial<SearchFilters>): SearchFilters => ({ ...NO_FILTERS, ...changes });

describe("the address", () => {
  it("gives back the filters it was written from", () => {
    for (const one of [
      NO_FILTERS,
      filters({ kind: "voice", when: "year", entity: 12 }),
      filters({ when: "month" }),
      filters({ when: "dates", from: "2026-03-03", to: "2026-05-09" }),
      filters({ when: "dates", from: "2026-03-03" }),
      filters({ when: "dates", to: "2026-05-09" }),
    ]) {
      expect(filtersFrom(addressOf("", one))).toEqual(one);
    }
  });

  it("names every part, so one that was cleared leaves the address", () => {
    expect(addressOf("  sea  ", NO_FILTERS)).toEqual({ q: "sea", kind: undefined, when: undefined, from: undefined, to: undefined, entity: undefined });
  });

  it("does not keep dates that are not in use", () => {
    expect(addressOf("", filters({ when: "year", from: "2026-03-03" }))).toMatchObject({ when: "year", from: undefined });
  });

  it("ignores what it does not know", () => {
    expect(filtersFrom({ kind: "smell", when: "someday", from: "2026-02-31", to: "x", entity: "dana" })).toEqual(NO_FILTERS);
    expect(filtersFrom({ entity: "0" })).toEqual(NO_FILTERS);
    expect(filtersFrom({ kind: ["voice", "text"] }).kind).toBe("voice");
  });
});

describe("what is asked of the journal", () => {
  it("is the words alone without filters, exactly as before", () => {
    expect(searchPath("sea & salt", NO_FILTERS, TODAY)).toBe("/api/search?q=sea%20%26%20salt");
  });

  it("is nothing without words or filters", () => {
    expect(searchPath("  ", NO_FILTERS, TODAY)).toBeNull();
    expect(searchPath("", filters({ when: "dates" }), TODAY)).toBeNull();
  });

  it("turns this month and this year into days", () => {
    expect(searchPath("", filters({ when: "month" }), TODAY)).toBe("/api/search?q=&from=2026-12-01&to=2026-12-31");
    expect(searchPath("", filters({ when: "month" }), "2028-02-10")).toBe("/api/search?q=&from=2028-02-01&to=2028-02-29");
    expect(searchPath("sea", filters({ when: "year", kind: "photo", entity: 4 }), TODAY)).toBe("/api/search?q=sea&kind=photo&from=2026-01-01&to=2026-12-31&entity=4");
  });

  it("takes two dates in either order, or only one", () => {
    expect(searchPath("", filters({ when: "dates", from: "2026-05-09", to: "2026-03-03" }), TODAY)).toBe("/api/search?q=&from=2026-03-03&to=2026-05-09");
    expect(searchPath("", filters({ when: "dates", to: "2026-03-03" }), TODAY)).toBe("/api/search?q=&to=2026-03-03");
  });
});

describe("the line that says what is on", () => {
  it("reads as one phrase", () => {
    expect(filterSummary(filters({ kind: "voice", when: "year", entity: 3 }), "Dana")).toBe("Voice, this year, Dana");
    expect(filterSummary(filters({ when: "month" }), null)).toBe("This month");
    expect(filterSummary(filters({ entity: 3 }), "iPad")).toBe("iPad");
    expect(filterSummary(NO_FILTERS, null)).toBe("");
  });

  it("says the dates", () => {
    const [march, may] = [dayAndMonth("2025-03-03"), dayAndMonth("2025-05-09")];
    expect(filterSummary(filters({ when: "dates", from: "2025-03-03", to: "2025-05-09" }), null)).toBe(`${march} to ${may}`);
    expect(filterSummary(filters({ when: "dates", from: "2025-05-09", to: "2025-03-03" }), null)).toBe(`${march} to ${may}`);
    expect(filterSummary(filters({ when: "dates", from: "2025-03-03", to: "2025-03-03" }), null)).toBe(march);
    expect(filterSummary(filters({ kind: "text", when: "dates", from: "2025-03-03" }), null)).toBe(`Written, from ${march}`);
    expect(filterSummary(filters({ when: "dates", to: "2025-05-09" }), null)).toBe(`Until ${may}`);
  });

  it("does not hide a name it has not learned yet", () => {
    expect(filterSummary(filters({ entity: 3 }), null)).toBe("One name");
  });

  it("two dates chosen and neither filled in is no filter", () => {
    expect(anyFilter(filters({ when: "dates" }))).toBe(false);
    expect(anyFilter(filters({ entity: 1 }))).toBe(true);
  });
});

describe("the line under the field", () => {
  it("says what it said before, without filters", () => {
    expect(statusText(null)).toBe("Words, names, or what a moment was about.");
    expect(statusText({ query: "sea", filtered: false, count: 0 })).toBe('Nothing mentions "sea".');
    expect(statusText({ query: "sea", filtered: false, count: 1 })).toBe("1 moment");
    expect(statusText({ query: "sea", filtered: false, count: 40 })).toBe("40 moments");
  });

  it("says when the filter is why, and when there are more", () => {
    expect(statusText({ query: "sea", filtered: true, count: 0 })).toBe('Nothing mentions "sea" with this filter.');
    expect(statusText({ query: "", filtered: true, count: 0 })).toBe("Nothing fits this filter.");
    expect(statusText({ query: "", filtered: true, count: 3 })).toBe("3 moments, newest first");
    expect(statusText({ query: "", filtered: true, count: 1 })).toBe("1 moment");
    expect(statusText({ query: "", filtered: true, count: 40 })).toBe("The newest 40 moments");
  });
});

describe("an address that changes while the search is open", () => {
  it("reads the same however it was written", () => {
    expect(addressKey({ kind: "voice", q: ["sea & sun", "x"] })).toBe(addressKey(addressOf(" sea & sun ", filters({ kind: "voice" }))));
    expect(addressKey({ q: "", kind: undefined })).toBe("");
  });

  it("is left alone when the screen wrote it, even when a later one is already on its way", () => {
    expect(addressMoved(["", "q=a", "q=ab"], "q=a")).toEqual({ ours: ["q=a", "q=ab"], does: "nothing" });
    expect(addressMoved(["q=a", "q=ab"], "q=ab")).toEqual({ ours: ["q=ab"], does: "nothing" });
  });

  it("is followed when a link brought it", () => {
    expect(addressMoved(["q=a"], "entity=2")).toEqual({ ours: ["entity=2"], does: "follow" });
  });

  it("is written back when the navigation came without one", () => {
    expect(addressMoved(["q=a"], "")).toEqual({ ours: [""], does: "restore" });
  });
});
