import { isDate, localDate, localParts, zonedToUtc } from "../domain/time";

// The day an imported entry is about. Day One gives an instant and a zone.
// Apple Journal gives a line of text in the phone's language, so month names
// come from Intl, and an all-digit date that can be read two ways is settled by
// the rest of the export or not at all.

// --- Day One ------------------------------------------------------------------------

/** The day and the instant of "2024-08-28T21:30:00Z", on the clocks of the entry's own zone. Null when there is no reading it. */
export function dayOfInstant(stamp: unknown, zone: unknown, ownerZone: string): { on: string; at: string } | null {
  if (typeof stamp !== "string") return null;
  const parts = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?)\s*(Z|[+-]\d\d:?\d\d)?$/i.exec(stamp.trim());
  if (!parts || !isDate(parts[1]!)) return null;
  const offset = parts[3] ? parts[3].toUpperCase().replace(/^([+-]\d\d)(\d\d)$/, "$1:$2") : "Z";
  const instant = new Date(`${parts[1]}T${parts[2]}${offset}`);
  if (Number.isNaN(instant.getTime())) return null;
  for (const candidate of [zoneName(zone), ownerZone, "UTC"]) {
    if (!candidate) continue;
    try {
      const on = localDate(instant, candidate);
      return isDate(on) ? { on, at: instant.toISOString() } : null;
    } catch {
      // Not a zone Intl knows: the next one.
    }
  }
  return null;
}

/** Phones also write a zone as "GMT+0300". */
function zoneName(zone: unknown): string | null {
  if (typeof zone !== "string" || !zone.trim()) return null;
  const offset = /^(?:GMT|UTC)([+-])(\d{1,2}):?(\d\d)?$/i.exec(zone.trim());
  return offset ? `${offset[1]}${offset[2]!.padStart(2, "0")}:${offset[3] ?? "00"}` : zone.trim();
}

// --- Apple Journal --------------------------------------------------------------------

/** "2024-08-28" at the start of a file name. */
export function dayOfFileName(name: string): string | null {
  const parts = /^(\d{4})[-_.](\d\d)[-_.](\d\d)(?!\d)/.exec(name);
  return parts ? day(parts[1]!, parts[2]!, parts[3]!) : null;
}

export type DigitOrder = "day_first" | "month_first";

export type HeaderDate =
  | { kind: "day"; on: string; time: string | null; order: DigitOrder | null }
  /** "03/04/2024": two real days, one per order. */
  | { kind: "ambiguous"; dayFirst: string; monthFirst: string; time: string | null }
  | { kind: "none" };

// Croatian is left out on purpose: its "listopad" is October, and November in Polish and Czech.
const LOCALES = [
  ...["en", "he", "es", "fr", "de", "it", "pt", "pt-PT", "nl", "ru", "ar", "ar-EG", "ar-SY", "ar-MA", "ar-DZ", "ja", "zh", "ko"],
  ...["sv", "da", "nb", "fi", "pl", "cs", "uk", "tr", "el", "hu", "ro", "ca", "id"],
];

interface Names {
  month: Map<string, number>;
  pattern: RegExp;
  weekdays: Set<string>;
}

let names: Names | null = null;

function plain(text: string): string {
  return (
    text
      .normalize("NFKC")
      // Marks that only steer the direction of the text.
      .replace(/[\u200b-\u200f\u061c\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
      .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15))
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** Month and weekday names in every language above, long and short, as Intl writes them. */
function knownNames(): Names {
  if (names) return names;
  const month = new Map<string, number>();
  const weekdays = new Set<string>();
  const clashes = new Set<string>();
  const forms: Intl.DateTimeFormatOptions[] = [{ month: "long" }, { month: "short" }, { month: "long", day: "numeric", year: "numeric" }, { month: "short", day: "numeric", year: "numeric" }];
  for (const locale of LOCALES) {
    const part = (options: Intl.DateTimeFormatOptions, type: "month" | "weekday", date: Date) => {
      const shown = new Intl.DateTimeFormat(`${locale}-u-ca-gregory-nu-latn`, { ...options, timeZone: "UTC" }).formatToParts(date).find((one) => one.type === type);
      return plain(shown?.value ?? "").replace(/[^\p{L}\p{M}]+$/u, "");
    };
    for (let index = 0; index < 12; index += 1) {
      for (const form of forms) {
        const name = part(form, "month", new Date(Date.UTC(2024, index, 15)));
        // "8月" is digits, read without names.
        if (name.length < 2 || /[\d月월]/.test(name)) continue;
        if (month.has(name) && month.get(name) !== index + 1) clashes.add(name);
        month.set(name, index + 1);
      }
    }
    for (let index = 0; index < 7; index += 1) {
      for (const weekday of ["long", "short"] as const) weekdays.add(part({ weekday }, "weekday", new Date(Date.UTC(2024, 0, 1 + index))));
    }
  }
  // The same word for two months in two languages says nothing.
  for (const name of clashes) month.delete(name);
  const words = [...month.keys()].sort((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // Hebrew writes "in August" as one word: באוגוסט. Catalan and French run "d'" into the name.
  names = { month, weekdays, pattern: new RegExp(`(?<![\\p{L}\\p{M}])ב?(${words.join("|")})(?![\\p{L}\\p{M}])`, "gu") };
  return names;
}

const TIME = /(午前|午後|上午|下午|中午|早上|晚上|凌晨|오전|오후)?\s*(?<!\d)(\d{1,2})\s?[:h]\s?(\d\d)(?::\d\d)?(?!\d)\s*(a\.?\s?m\b\.?|p\.?\s?m\b\.?|ص|م(?![\p{L}])|πμ|μμ|לפנה|אחה)?/u;
const LATER = /^(午後|下午|中午|晚上|오후|p|م|μμ|אחה)/;
const EARLIER = /^(午前|上午|早上|凌晨|오전|a|ص|πμ|לפנה)/;

/** Reads the day, and the time when there is one, out of a page's header. */
export function readHeader(header: string): HeaderDate {
  let text = plain(header);
  if (text.length > 200) return { kind: "none" };

  let time: string | null = null;
  const clock = TIME.exec(text);
  if (clock) {
    const mark = clock[1] ?? clock[4] ?? "";
    let hour = Number(clock[2]);
    if (LATER.test(mark) && hour < 12) hour += 12;
    else if (EARLIER.test(mark) && hour === 12) hour = 0;
    if (hour < 24 && Number(clock[3]) < 60) time = `${String(hour).padStart(2, "0")}:${clock[3]}`;
    text = `${text.slice(0, clock.index)} ${text.slice(clock.index + clock[0].length)}`;
  }
  const found = (on: string | null, order: DigitOrder | null = null): HeaderDate => (on ? { kind: "day", on, time, order } : { kind: "none" });

  const asian = /(\d{4}) ?[年년] ?(\d{1,2}) ?[月월] ?(\d{1,2}) ?[日일]/.exec(text);
  if (asian) return found(day(asian[1]!, asian[2]!, asian[3]!));

  const yearFirst = /(?<!\d)(\d{4}) ?[-/.] ?(\d{1,2}) ?[-/.] ?(\d{1,2})(?!\d)/.exec(text);
  if (yearFirst) return found(day(yearFirst[1]!, yearFirst[2]!, yearFirst[3]!));

  const yearLast = /(?<!\d)(\d{1,2}) ?[-/.] ?(\d{1,2}) ?[-/.] ?(\d{4})(?!\d)/.exec(text);
  if (yearLast) {
    const [, first, second, year] = yearLast as unknown as [string, string, string, string];
    const dayFirst = day(year, second, first);
    const monthFirst = day(year, first, second);
    if (dayFirst && monthFirst && dayFirst !== monthFirst) return { kind: "ambiguous", dayFirst, monthFirst, time };
    if (dayFirst && monthFirst) return found(dayFirst);
    return dayFirst ? found(dayFirst, "day_first") : found(monthFirst, "month_first");
  }

  const known = knownNames();
  let months = [...text.matchAll(known.pattern)].map((match) => ({ name: match[1]!, month: known.month.get(match[1]!)!, at: match.index }));
  // "mar." is Tuesday in Spanish, French and Italian, and March: another month in the line settles it.
  if (new Set(months.map((one) => one.month)).size > 1) months = months.filter((one) => !known.weekdays.has(one.name));
  if (new Set(months.map((one) => one.month)).size !== 1) return { kind: "none" };
  const numbers = [...text.matchAll(/\d+/g)].map((match) => ({ digits: match[0], at: match.index }));
  const years = numbers.filter((one) => one.digits.length === 4);
  const days = numbers.filter((one) => one.digits.length <= 2);
  if (years.length !== 1 || days.length === 0) return { kind: "none" };
  const where = months.at(-1)!.at;
  const nearest = days.reduce((best, one) => (Math.abs(one.at - where) < Math.abs(best.at - where) ? one : best));
  return found(day(years[0]!.digits, String(months[0]!.month), nearest.digits));
}

/** True for a line that is a date and nothing else, give or take a joining word ("at", "de", "יום"). */
export function isOnlyDate(line: string): boolean {
  if (line.length > 80 || readHeader(line).kind === "none") return false;
  const known = knownNames();
  const rest = plain(line)
    .replace(known.pattern, " ")
    .split(/[^\p{L}\p{M}]+/u)
    .filter((word) => !known.weekdays.has(word) && !/^[年月日년월일]$|曜日$|^星期|요일$/.test(word));
  return rest.join("").length <= 8;
}

/** Whether this export writes the day or the month first, from the dates in it that can only be read one way. */
export class DigitOrders {
  private readonly seen = new Set<DigitOrder>();

  /** `known` is the day when something else already says it, such as the file's name. */
  add(date: HeaderDate, known: string | null = null) {
    if (date.kind === "day" && date.order) this.seen.add(date.order);
    if (date.kind === "ambiguous" && known === date.dayFirst) this.seen.add("day_first");
    if (date.kind === "ambiguous" && known === date.monthFirst) this.seen.add("month_first");
  }

  /** Null when nothing says, or when the export says both. */
  get order(): DigitOrder | null {
    return this.seen.size === 1 ? [...this.seen][0]! : null;
  }
}

/** The instant a clock showed this time on this day; null when there is no such zone. */
export function instantOn(on: string, time: string, zone: string): string | null {
  try {
    localParts(new Date(0), zone);
    return zonedToUtc(on, time, zone).toISOString();
  } catch {
    return null;
  }
}

/** A real day, in a year a journal can be from: a Buddhist or Islamic year is not taken for ours. */
function day(year: string, month: string, date: string): string | null {
  const on = `${year}-${month.padStart(2, "0")}-${date.padStart(2, "0")}`;
  return Number(year) >= 1800 && Number(year) <= 2200 && isDate(on) ? on : null;
}
