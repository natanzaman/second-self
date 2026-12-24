import { describe, expect, it } from "vitest";
import { chosenSpan, dayProblem, defaultDay, draftOf, later, readDraft, readyLine } from "../src/lib/letters";

describe("the day it opens", () => {
  it("counts months and years by the calendar, ending on a month's last day when it is shorter", () => {
    expect(later("2026-12-24", 1)).toBe("2027-01-24");
    expect(later("2026-12-24", 60)).toBe("2031-12-24");
    expect(later("2027-01-31", 1)).toBe("2027-02-28");
    expect(later("2028-02-29", 12)).toBe("2029-02-28");
    expect(later("2026-08-31", 6)).toBe("2027-02-28");
  });

  it("knows which quick choice a day is, and that any other day is its own", () => {
    expect(chosenSpan("2027-01-24", "2026-12-24")).toBe("1");
    expect(chosenSpan(defaultDay("2026-12-24"), "2026-12-24")).toBe("12");
    expect(chosenSpan("2027-01-25", "2026-12-24")).toBe("other");
  });

  it("must be after today and within fifty years", () => {
    expect(dayProblem("2026-12-24", "2026-12-24")).not.toBeNull();
    expect(dayProblem("2020-01-01", "2026-12-24")).not.toBeNull();
    expect(dayProblem("2076-12-25", "2026-12-24")).not.toBeNull();
    expect(dayProblem("2026-12-25", "2026-12-24")).toBeNull();
    expect(dayProblem("2076-12-24", "2026-12-24")).toBeNull();
  });
});

describe("the draft kept on the device", () => {
  const draft = { body: "Dear later me", open_on: "2027-06-01", uid: "a" };

  it("comes back as it was, with the id it may already have been sent under", () => {
    expect(readDraft(draftOf(draft), "2026-12-24", "b")).toEqual(draft);
  });

  it("moves on a day that has passed, and keeps the id so a letter already saved is not saved twice", () => {
    expect(readDraft(draftOf(draft), "2027-06-01", "b")).toEqual({ ...draft, open_on: "2028-06-01" });
  });

  it("starts empty when there is none or it cannot be read", () => {
    const empty = { body: "", open_on: "2027-12-24", uid: "b" };
    for (const kept of [null, "", "{", "null", "7", '{"body":3}']) expect(readDraft(kept, "2026-12-24", "b")).toEqual(empty);
  });

  it("never loses the words for want of the rest", () => {
    expect(readDraft('{"body":"x","open_on":5}', "2026-12-24", "b")).toEqual({ body: "x", open_on: "2027-12-24", uid: "b" });
  });

  it("is nothing to keep when only spaces were written", () => {
    expect(draftOf({ ...draft, body: " \n" })).toBeNull();
  });
});

it("says when a ready letter was written", () => {
  expect(readyLine("3 March")).toBe("A letter you wrote on 3 March is ready to open.");
});
