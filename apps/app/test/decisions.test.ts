import type { Decision } from "@second-self/shared";
import { describe, expect, it } from "vitest";
import { calibrationText, confidenceText, dayAfterMonths, reviewDay } from "../src/lib/decisions";

const looked = (confidence: number | null, verdict: Decision["verdict"]) => ({ confidence, verdict });
const many = (count: number, confidence: number | null, verdict: Decision["verdict"]) => Array.from({ length: count }, () => looked(confidence, verdict));

describe("the day to look again", () => {
  it("is the same day some months on, or the month's last when it has no such day", () => {
    expect(dayAfterMonths("2026-11-20", 1)).toBe("2026-12-20");
    expect(dayAfterMonths("2026-11-30", 3)).toBe("2027-02-28");
    expect(dayAfterMonths("2028-02-29", 12)).toBe("2029-02-28");
    expect(dayAfterMonths("2026-12-31", 12)).toBe("2027-12-31");
  });

  it("follows the choice made", () => {
    expect(reviewDay("month", "2026-11-20", "2030-01-01")).toBe("2026-12-20");
    expect(reviewDay("quarter", "2026-11-20", "2030-01-01")).toBe("2027-02-20");
    expect(reviewDay("year", "2026-11-20", "2030-01-01")).toBe("2027-11-20");
    expect(reviewDay("day", "2026-11-20", "2030-01-01")).toBe("2030-01-01");
    expect(reviewDay("never", "2026-11-20", "2030-01-01")).toBeNull();
  });
});

describe("how sure", () => {
  it("is said in words with its number, or the number alone when it is none of the choices", () => {
    expect(confidenceText(90)).toBe("Very sure (90%)");
    expect(confidenceText(42)).toBe("42% sure");
    expect(confidenceText(0)).toBe("0% sure");
    expect(confidenceText(null)).toBeNull();
  });
});

describe("the line above the ones looked at again", () => {
  it("waits for five that say how sure", () => {
    expect(calibrationText([])).toBeNull();
    expect(calibrationText([...many(4, 90, "expected"), ...many(6, null, "better")])).toBeNull();
    expect(calibrationText(many(5, 90, "expected"))).toBe("When you were 90% sure, it went as expected or better 5 times out of 5.");
  });

  it("speaks of the confidence used most, the surer one when two are even", () => {
    expect(calibrationText([...many(4, 90, "expected"), ...many(3, 90, "better"), ...many(2, 90, "worse"), ...many(3, 60, "worse")])).toBe("When you were 90% sure, it went as expected or better 7 times out of 9.");
    expect(calibrationText([...many(3, 60, "worse"), ...many(1, 75, "better"), ...many(2, 75, "worse")])).toBe("When you were 75% sure, it went as expected or better 1 time out of 3.");
  });

  it("speaks of all of them when no confidence was used three times", () => {
    expect(calibrationText([looked(50, "better"), looked(60, "worse"), looked(75, "expected"), looked(90, "better"), looked(99, "expected")])).toBe("Of 5 decisions where you said how sure you were, 4 went as expected or better.");
  });
});
