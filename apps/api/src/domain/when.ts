import type { ISODate, PartOfDay } from "@second-self/shared";

// Turning the date and time words in an entry into a calendar day and a clock
// time. The model only classifies the words ("tomorrow", "friday", "next
// week"); the calendar arithmetic is done here, where it can be tested: month
// ends, year ends, weekdays, and the owner's time zone.

export const DAY_WORDS = [
  "",
  "today",
  "tonight",
  "tomorrow",
  "day_after_tomorrow",
  "yesterday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "weekend",
  "this_week",
  "next_week",
  "this_month",
  "next_month",
  "date",
] as const;
export type DayWord = (typeof DAY_WORDS)[number];

/** What the model reports about the "when" of an intention or event: a classification, no arithmetic. */
export interface WhenWords {
  /** The date and time words exactly as said: "tomorrow morning", "by Friday at 6". */
  words: string;
  day: DayWord | string;
  /** "next" for "next Friday" / "Friday next week". */
  week: "" | "this" | "next" | string;
  /** For day "date": "YYYY-MM-DD", "MM-DD" or a day of the month "DD". */
  date_text: string;
  /** "HH:MM", 24-hour, or "". */
  time: string;
  part_of_day: "" | "morning" | "afternoon" | "evening" | "night" | string;
  /** True for "by Friday", "before the end of the month". */
  deadline: boolean;
  /**
   * True when it must be done before the day named, not on it: "before her
   * birthday on the 12th" names the 12th and is due by the 11th. Asked for
   * from extract@2 on; earlier extractions do not have it.
   */
  before?: boolean;
}

export interface ResolvedWhen {
  date: ISODate | null;
  /** "HH:MM" */
  time: string | null;
  part_of_day: PartOfDay | null;
  deadline: boolean;
  /** How exact the date is: a day that was named, or the edge of a week or month. */
  precision: "day" | "week" | "month" | "none";
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function parse(date: ISODate): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!));
}

function format(date: Date): ISODate {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: ISODate, days: number): ISODate {
  const moved = parse(date);
  moved.setUTCDate(moved.getUTCDate() + days);
  return format(moved);
}

/** Whole days from one calendar day to another (positive when `to` is later). */
export function daysBetween(from: ISODate, to: ISODate): number {
  return Math.round((parse(to).getTime() - parse(from).getTime()) / 86_400_000);
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekdayOf(date: ISODate): number {
  return parse(date).getUTCDay();
}

/** The Monday of the week a day falls in. */
function mondayOf(date: ISODate): ISODate {
  return addDays(date, -((weekdayOf(date) + 6) % 7));
}

function validDate(year: number, month: number, day: number): ISODate | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return format(date);
}

function explicitDate(text: string, base: ISODate): ISODate | null {
  const [baseYear, baseMonth, baseDay] = base.split("-").map(Number) as [number, number, number];
  const full = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (full) return validDate(Number(full[1]), Number(full[2]), Number(full[3]));

  const monthDay = text.match(/^(\d{1,2})-(\d{1,2})$/);
  if (monthDay) {
    const thisYear = validDate(baseYear, Number(monthDay[1]), Number(monthDay[2]));
    // A month and day already behind us means next year's.
    if (thisYear && thisYear >= base) return thisYear;
    return validDate(baseYear + 1, Number(monthDay[1]), Number(monthDay[2])) ?? thisYear;
  }

  const dayOnly = text.match(/^(\d{1,2})$/);
  if (dayOnly) {
    const day = Number(dayOnly[1]);
    if (day >= baseDay) {
      const thisMonth = validDate(baseYear, baseMonth, day);
      if (thisMonth) return thisMonth;
    }
    // "the 3rd", said on the 28th, is next month's. Skip a month that has no such day.
    for (let ahead = 1; ahead <= 2; ahead++) {
      const month = baseMonth + ahead;
      const found = validDate(baseYear + Math.floor((month - 1) / 12), ((month - 1) % 12) + 1, day);
      if (found) return found;
    }
  }
  return null;
}

function cleanTime(text: string): string | null {
  const match = text.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** The day and time some words point at, counted from the day the entry is about. */
export function resolveWhen(when: Partial<WhenWords> | null | undefined, base: ISODate): ResolvedWhen {
  const day = String(when?.day ?? "").toLowerCase();
  const time = cleanTime(String(when?.time ?? ""));
  const said = String(when?.part_of_day ?? "").toLowerCase();
  let partOfDay: PartOfDay | null = said === "night" ? "evening" : said === "morning" || said === "afternoon" || said === "evening" ? said : null;
  const before = when?.before === true;
  const deadline = when?.deadline === true || before;
  const nextWeek = String(when?.week ?? "").toLowerCase() === "next";

  let date: ISODate | null = null;
  let precision: ResolvedWhen["precision"] = "day";

  const weekday = WEEKDAYS.indexOf(day);
  if (weekday >= 0) {
    if (nextWeek) {
      // "next Friday": the Friday of the week after this one.
      date = addDays(mondayOf(base), 7 + ((weekday + 6) % 7));
    } else {
      // "Friday": the next one to come. Said on a Friday, it means a week from now.
      const ahead = (weekday - weekdayOf(base) + 7) % 7;
      date = addDays(base, ahead === 0 ? 7 : ahead);
    }
  } else {
    switch (day) {
      case "today":
        date = base;
        break;
      case "tonight":
        date = base;
        partOfDay ??= "evening";
        break;
      case "tomorrow":
        date = addDays(base, 1);
        break;
      case "day_after_tomorrow":
        date = addDays(base, 2);
        break;
      case "yesterday":
        date = addDays(base, -1);
        break;
      case "weekend": {
        // The coming Saturday; during a weekend, the weekend it is.
        const today = weekdayOf(base);
        date = today === 6 || today === 0 ? base : addDays(base, 6 - today);
        if (nextWeek) date = addDays(date, 7);
        break;
      }
      case "this_week":
        date = addDays(mondayOf(base), 6); // by the end of this week
        precision = "week";
        break;
      case "next_week":
        date = addDays(mondayOf(base), 13); // by the end of next week
        precision = "week";
        break;
      case "this_month": {
        const [year, month] = base.split("-").map(Number) as [number, number];
        date = format(new Date(Date.UTC(year, month, 0))); // the last day of this month
        precision = "month";
        break;
      }
      case "next_month": {
        const [year, month] = base.split("-").map(Number) as [number, number];
        date = format(new Date(Date.UTC(year, month + 1, 0))); // the last day of next month
        precision = "month";
        break;
      }
      case "date":
        date = explicitDate(String(when?.date_text ?? "").trim(), base);
        break;
      default:
        // No day was named. A time or a part of the day alone means the entry's own day.
        if (time || partOfDay) date = base;
    }
  }

  if (!date) return { date: null, time: null, part_of_day: null, deadline, precision: "none" };
  // "Before" a day moves the date to the day before it, with these exceptions. A time or a part
  // of the day names a moment on the day itself ("before 6 on Friday", "before Friday
  // afternoon"), so it stays on that day. The entry's own day ("before tonight", "before
  // lunch") stays that day. "Before the end of the week or month" is its end. "Before next
  // week or month" is the end of this one. And it is never earlier than the entry's own day.
  const ownDay = day === "today" || day === "tonight" || day === "";
  if (before && !time && !partOfDay && !ownDay && day !== "this_week" && day !== "this_month") {
    const [year, month] = base.split("-").map(Number) as [number, number];
    if (day === "next_week") date = addDays(mondayOf(base), 6);
    else if (day === "next_month") date = format(new Date(Date.UTC(year, month, 0)));
    else date = addDays(date, -1);
    if (date < base) date = base;
    return { date, time: null, part_of_day: null, deadline, precision: "day" };
  }
  return { date, time, part_of_day: time ? null : partOfDay, deadline, precision };
}

// --- time zones -------------------------------------------------------------------

export function validTimeZone(zone: string | null | undefined): string {
  if (!zone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return "UTC";
  }
}

/** How far a zone's wall clock is ahead of UTC at an instant, in minutes. */
function offsetMinutes(instant: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(read("year"), read("month") - 1, read("day"), read("hour"), read("minute"), read("second"));
  return Math.round((wall - instant.getTime()) / 60_000);
}

/** The instant at which a zone's clocks read this day and time. */
export function instantIn(zone: string, date: ISODate, time: string): Date {
  const tz = validTimeZone(zone);
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  const wall = Date.UTC(year, month - 1, day, hours, minutes);
  // The offset depends on the instant, which depends on the offset: settle it in two steps (daylight saving).
  let instant = new Date(wall - offsetMinutes(new Date(wall), tz) * 60_000);
  instant = new Date(wall - offsetMinutes(instant, tz) * 60_000);
  // A time the clocks skip in spring has no instant: when that settled before the gap, move past it.
  const short = wall - (instant.getTime() + offsetMinutes(instant, tz) * 60_000);
  return short > 0 ? new Date(instant.getTime() + short) : instant;
}

/** The calendar day it is in a zone at an instant. */
export function dayIn(zone: string, instant: Date = new Date()): ISODate {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: validTimeZone(zone), year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instant);
  const read = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${read("year")}-${read("month")}-${read("day")}`;
}
