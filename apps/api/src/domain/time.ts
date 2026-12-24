// Days and clock times in the owner's own time zone.
//
// A schedule item is a local day and a local time ("tomorrow at nine" means
// your nine), while a reminder is an instant. These helpers move between the
// two using the IANA zone the client reported.

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let found = formatters.get(zone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, found);
  }
  return found;
}

/** The calendar day and clock time an instant falls on in a zone. */
export function localParts(instant: Date, zone: string): { date: string; time: string } {
  const parts: Record<string, string> = {};
  for (const part of formatter(zone).formatToParts(instant)) parts[part.type] = part.value;
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export function localDate(instant: Date, zone: string): string {
  return localParts(instant, zone).date;
}

/** The instant a local day and time ("YYYY-MM-DD", "HH:MM") names in a zone. */
export function zonedToUtc(date: string, time: string, zone: string): Date {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  let guess = wanted;
  // Two rounds settle it even across a daylight-saving change.
  for (let round = 0; round < 2; round += 1) {
    const shown = localParts(new Date(guess), zone);
    guess -= Date.parse(`${shown.date}T${shown.time}:00Z`) - wanted;
  }
  // A time the clocks skip in spring has no instant. West of UTC the rounds settle
  // before the gap; move past it, as they already do east of UTC.
  const settled = localParts(new Date(guess), zone);
  guess += Math.max(0, wanted - Date.parse(`${settled.date}T${settled.time}:00Z`));
  return new Date(guess);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The instants a local day starts and ends (end exclusive). */
export function dayRange(date: string, zone: string): { start: Date; end: Date } {
  return { start: zonedToUtc(date, "00:00", zone), end: zonedToUtc(addDays(date, 1), "00:00", zone) };
}

/** A real calendar day written "YYYY-MM-DD" (one check, shared with the apps). */
export { isCalendarDate as isDate } from "@second-self/shared";
