import { describe, expect, test } from "vitest";
import { addDays, dayIn, daysBetween, instantIn, resolveWhen, validTimeZone, weekdayOf } from "../src/domain/when";

// 2026-11-27 is a Friday.
const FRIDAY = "2026-11-27";

describe("resolving the date words in an entry", () => {
  test("days counted from the day the entry is about", () => {
    expect(weekdayOf(FRIDAY)).toBe(5);
    expect(resolveWhen({ day: "today" }, FRIDAY).date).toBe("2026-11-27");
    expect(resolveWhen({ day: "tomorrow", part_of_day: "morning" }, FRIDAY)).toEqual({ date: "2026-11-28", time: null, part_of_day: "morning", deadline: false, precision: "day" });
    expect(resolveWhen({ day: "day_after_tomorrow" }, FRIDAY).date).toBe("2026-11-29");
    expect(resolveWhen({ day: "yesterday" }, FRIDAY).date).toBe("2026-11-26");
    expect(resolveWhen({ day: "tonight" }, FRIDAY)).toMatchObject({ date: "2026-11-27", part_of_day: "evening" });
  });

  test("a weekday is the next one to come, and never today", () => {
    expect(resolveWhen({ day: "saturday" }, FRIDAY).date).toBe("2026-11-28");
    expect(resolveWhen({ day: "monday" }, FRIDAY).date).toBe("2026-11-30");
    expect(resolveWhen({ day: "thursday" }, FRIDAY).date).toBe("2026-12-03"); // across the month end
    expect(resolveWhen({ day: "friday", deadline: true }, FRIDAY)).toMatchObject({ date: "2026-12-04", deadline: true });
    expect(resolveWhen({ day: "Friday" }, "2026-12-31").date).toBe("2027-01-01"); // across the year end
  });

  test("'next Friday' is the Friday of the following week", () => {
    expect(resolveWhen({ day: "friday", week: "next" }, FRIDAY).date).toBe("2026-12-04");
    expect(resolveWhen({ day: "friday", week: "next" }, "2026-11-23").date).toBe("2026-12-04"); // said on Monday
    expect(resolveWhen({ day: "monday", week: "next" }, FRIDAY).date).toBe("2026-11-30");
    expect(resolveWhen({ day: "sunday", week: "next" }, FRIDAY).date).toBe("2026-12-06");
  });

  test("weeks, weekends and months resolve to their edge and say they are not exact", () => {
    expect(resolveWhen({ day: "weekend" }, FRIDAY)).toMatchObject({ date: "2026-11-28", precision: "day" });
    expect(resolveWhen({ day: "weekend" }, "2026-11-29").date).toBe("2026-11-29"); // already the weekend
    expect(resolveWhen({ day: "this_week" }, FRIDAY)).toMatchObject({ date: "2026-11-29", precision: "week" });
    expect(resolveWhen({ day: "next_week" }, FRIDAY)).toMatchObject({ date: "2026-12-06", precision: "week" });
    expect(resolveWhen({ day: "this_month" }, FRIDAY)).toMatchObject({ date: "2026-11-30", precision: "month" });
    expect(resolveWhen({ day: "next_month" }, FRIDAY)).toMatchObject({ date: "2026-12-31", precision: "month" });
    expect(resolveWhen({ day: "this_month" }, "2028-02-10").date).toBe("2028-02-29"); // a leap February
    expect(resolveWhen({ day: "next_month" }, "2026-12-15").date).toBe("2027-01-31");
  });

  test("named dates: full, month and day, or just a day of the month", () => {
    expect(resolveWhen({ day: "date", date_text: "2026-12-03" }, FRIDAY).date).toBe("2026-12-03");
    expect(resolveWhen({ day: "date", date_text: "12-03" }, FRIDAY).date).toBe("2026-12-03");
    expect(resolveWhen({ day: "date", date_text: "01-05" }, FRIDAY).date).toBe("2027-01-05"); // already past this year
    expect(resolveWhen({ day: "date", date_text: "30" }, FRIDAY).date).toBe("2026-11-30");
    expect(resolveWhen({ day: "date", date_text: "3" }, FRIDAY).date).toBe("2026-12-03"); // "the 3rd", said on the 27th
    expect(resolveWhen({ day: "date", date_text: "31" }, "2027-01-31").date).toBe("2027-01-31");
    expect(resolveWhen({ day: "date", date_text: "31" }, "2027-02-10").date).toBe("2027-03-31"); // February has no 31st
    expect(resolveWhen({ day: "date", date_text: "02-30" }, FRIDAY).date).toBeNull(); // no such day
    expect(resolveWhen({ day: "date", date_text: "soon" }, FRIDAY)).toMatchObject({ date: null, precision: "none" });
  });

  test("a time or a part of the day alone means the entry's own day; a time outranks a part of the day", () => {
    expect(resolveWhen({ day: "", time: "18:00" }, FRIDAY)).toMatchObject({ date: "2026-11-27", time: "18:00", part_of_day: null });
    expect(resolveWhen({ day: "", part_of_day: "night" }, FRIDAY)).toMatchObject({ date: "2026-11-27", part_of_day: "evening" });
    expect(resolveWhen({ day: "tomorrow", time: "6:30", part_of_day: "morning" }, FRIDAY)).toMatchObject({ date: "2026-11-28", time: "06:30", part_of_day: null });
    expect(resolveWhen({ day: "tomorrow", time: "25:00" }, FRIDAY).time).toBeNull();
  });

  test("something to be done before a day is due the day before it, and is a deadline", () => {
    const THURSDAY = "2026-11-26";
    // "Before her birthday on 12 December": the event is on the 12th, the plan is due by the 11th.
    expect(resolveWhen({ day: "date", date_text: "12-12", deadline: true, before: true }, THURSDAY)).toEqual({ date: "2026-12-11", time: null, part_of_day: null, deadline: true, precision: "day" });
    // "Before Friday", across a month end; "before" alone makes it a deadline.
    expect(resolveWhen({ day: "friday", before: true }, "2026-11-30")).toMatchObject({ date: "2026-12-03", deadline: true });
    // "Before the 1st", said in November, is due on the last day of November.
    expect(resolveWhen({ day: "date", date_text: "1", before: true }, THURSDAY).date).toBe("2026-11-30");
    // "Before next week" is the end of this week; "before next month", the end of this one.
    expect(resolveWhen({ day: "next_week", before: true }, FRIDAY)).toMatchObject({ date: "2026-11-29", deadline: true });
    expect(resolveWhen({ day: "next_month", before: true }, FRIDAY)).toMatchObject({ date: "2026-11-30", deadline: true });
    // "By the 12th" is a deadline on the 12th itself.
    expect(resolveWhen({ day: "date", date_text: "12", deadline: true }, THURSDAY)).toMatchObject({ date: "2026-12-12", deadline: true });
    // "Before 6 on Friday" is a time on the day itself.
    expect(resolveWhen({ day: "friday", time: "18:00", before: true }, FRIDAY)).toMatchObject({ date: "2026-12-04", time: "18:00", deadline: true });
    // Never earlier than the entry's own day: the named day is that day, or "before" it would be over already.
    expect(resolveWhen({ day: "tonight", before: true }, THURSDAY)).toEqual({ date: THURSDAY, time: null, part_of_day: "evening", deadline: true, precision: "day" });
    expect(resolveWhen({ day: "today", before: true }, THURSDAY)).toMatchObject({ date: THURSDAY, deadline: true });
    expect(resolveWhen({ day: "today", part_of_day: "afternoon", before: true }, THURSDAY)).toMatchObject({ date: THURSDAY, part_of_day: "afternoon", deadline: true }); // "before lunch"
    expect(resolveWhen({ day: "", part_of_day: "afternoon", before: true }, THURSDAY)).toMatchObject({ date: THURSDAY, part_of_day: "afternoon", deadline: true });
    expect(resolveWhen({ day: "date", date_text: "26", before: true }, THURSDAY)).toMatchObject({ date: THURSDAY, deadline: true });
    expect(resolveWhen({ day: "tomorrow", before: true }, THURSDAY)).toMatchObject({ date: THURSDAY, deadline: true });
    // A part of the day said keeps the day and the part: "before Friday afternoon".
    expect(resolveWhen({ day: "friday", part_of_day: "afternoon", before: true }, THURSDAY)).toEqual({ date: "2026-11-27", time: null, part_of_day: "afternoon", deadline: true, precision: "day" });
    // "Before the end of the week / month" is the end of this week / month.
    expect(resolveWhen({ day: "this_week", before: true }, FRIDAY)).toMatchObject({ date: "2026-11-29", deadline: true });
    expect(resolveWhen({ day: "this_month", before: true }, FRIDAY)).toMatchObject({ date: "2026-11-30", deadline: true });
    // "Before the weekend": the Friday before it; said during the weekend, that day itself.
    expect(resolveWhen({ day: "weekend", before: true }, "2026-11-25")).toMatchObject({ date: "2026-11-27", deadline: true });
    expect(resolveWhen({ day: "weekend", before: true }, "2026-11-28")).toMatchObject({ date: "2026-11-28", deadline: true });
    // No day, nothing to be before.
    expect(resolveWhen({ day: "", before: true }, THURSDAY)).toMatchObject({ date: null, precision: "none" });
  });

  test("no date words means no date", () => {
    expect(resolveWhen({ day: "", time: "", part_of_day: "" }, FRIDAY)).toEqual({ date: null, time: null, part_of_day: null, deadline: false, precision: "none" });
    expect(resolveWhen(null, FRIDAY).date).toBeNull();
    expect(resolveWhen({ day: "someday" }, FRIDAY).date).toBeNull();
  });
});

describe("time zones", () => {
  test("a wall-clock time becomes the right instant in the owner's zone", () => {
    expect(instantIn("UTC", "2026-11-28", "18:00").toISOString()).toBe("2026-11-28T18:00:00.000Z");
    expect(instantIn("Asia/Jerusalem", "2026-11-28", "18:00").toISOString()).toBe("2026-11-28T16:00:00.000Z"); // UTC+2 in winter
    expect(instantIn("America/Los_Angeles", "2026-11-28", "18:00").toISOString()).toBe("2026-11-29T02:00:00.000Z"); // UTC-8, the next UTC day
    expect(instantIn("Asia/Kolkata", "2026-11-28", "00:15").toISOString()).toBe("2026-11-27T18:45:00.000Z"); // a half-hour zone, the previous UTC day
  });

  test("daylight saving is honoured on either side of the change", () => {
    expect(instantIn("America/New_York", "2026-03-07", "09:00").toISOString()).toBe("2026-03-07T14:00:00.000Z"); // EST
    expect(instantIn("America/New_York", "2026-03-08", "09:00").toISOString()).toBe("2026-03-08T13:00:00.000Z"); // EDT, from that morning
    expect(instantIn("Europe/London", "2026-10-25", "12:00").toISOString()).toBe("2026-10-25T12:00:00.000Z"); // back on GMT
  });

  test("a time the clocks skip in spring moves forward past the gap, never back", () => {
    expect(instantIn("America/New_York", "2026-03-08", "02:30").toISOString()).toBe("2026-03-08T07:30:00.000Z"); // 03:30 EDT
    expect(instantIn("Europe/Berlin", "2026-03-29", "02:30").toISOString()).toBe("2026-03-29T01:30:00.000Z"); // 03:30 CEST
    expect(dayIn("America/Santiago", instantIn("America/Santiago", "2026-09-06", "00:00"))).toBe("2026-09-06");
  });

  test("the calendar day depends on where you are", () => {
    const instant = new Date("2026-11-28T23:30:00Z");
    expect(dayIn("UTC", instant)).toBe("2026-11-28");
    expect(dayIn("Asia/Jerusalem", instant)).toBe("2026-11-29");
    expect(dayIn("America/Los_Angeles", instant)).toBe("2026-11-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(daysBetween("2026-11-27", "2026-12-03")).toBe(6);
    expect(daysBetween("2026-12-03", "2026-11-27")).toBe(-6);
  });

  test("an unknown zone falls back to UTC rather than failing", () => {
    expect(validTimeZone("Mars/Olympus")).toBe("UTC");
    expect(validTimeZone(null)).toBe("UTC");
    expect(instantIn("Mars/Olympus", "2026-11-28", "09:00").toISOString()).toBe("2026-11-28T09:00:00.000Z");
  });
});
