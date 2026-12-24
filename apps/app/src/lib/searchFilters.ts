import type { EntryKind } from "@second-self/shared";
import { ENTRY_KINDS, SEARCH_LIMIT, isCalendarDate } from "@second-self/shared/values";
import { dayAndMonth } from "./dates";
import { monthDays } from "./tracks";

// The search screen's filters: how they are kept in the address, what they ask
// of the journal, and how they are said. Pure, so it is checked without a
// phone or a browser (test/searchFilters.test.ts).

export type When = "any" | "month" | "year" | "dates";

export interface SearchFilters {
  kind: EntryKind | null;
  when: When;
  /** Only used when `when` is "dates". Either can be left open. */
  from: string | null;
  to: string | null;
  /** The id of a person, place, project or interest. */
  entity: number | null;
}

export const NO_FILTERS: SearchFilters = { kind: null, when: "any", from: null, to: null, entity: null };

/** What an entry of each kind is called, as on the timeline. */
export const KIND_LABELS: Record<EntryKind, string> = { text: "Written", voice: "Voice", photo: "Page", video: "Film" };

type AddressKey = "q" | "kind" | "when" | "from" | "to" | "entity";
export type Address = Partial<Record<AddressKey, string | string[]>>;

/** A part of the address; the first when it was given twice. */
export function oneOf(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/** The two dates in order, whichever way round they were picked. A date still being typed is left out. */
function datesOf({ from, to }: SearchFilters): { from: string | null; to: string | null } {
  const first = isCalendarDate(from) ? from : null;
  const last = isCalendarDate(to) ? to : null;
  return first && last && first > last ? { from: last, to: first } : { from: first, to: last };
}

export function filtersFrom(address: Address): SearchFilters {
  const kind = ENTRY_KINDS.find((one) => one === oneOf(address.kind)) ?? null;
  const entity = /^[1-9]\d{0,14}$/.test(oneOf(address.entity)) ? Number(oneOf(address.entity)) : null;
  const when = oneOf(address.when);
  if (when === "month" || when === "year") return { ...NO_FILTERS, kind, entity, when };
  const from = isCalendarDate(oneOf(address.from)) ? oneOf(address.from) : null;
  const to = isCalendarDate(oneOf(address.to)) ? oneOf(address.to) : null;
  return { kind, entity, when: from || to ? "dates" : "any", from, to };
}

/** Every part by name, undefined when it is not set, so that writing this over an address also clears it. */
export function addressOf(query: string, filters: SearchFilters): Record<AddressKey, string | undefined> {
  const dates = filters.when === "dates" ? datesOf(filters) : { from: null, to: null };
  return {
    q: query.trim() || undefined,
    kind: filters.kind ?? undefined,
    when: filters.when === "month" || filters.when === "year" ? filters.when : undefined,
    from: dates.from ?? undefined,
    to: dates.to ?? undefined,
    entity: filters.entity ? String(filters.entity) : undefined,
  };
}

const KEYS: AddressKey[] = ["q", "kind", "when", "from", "to", "entity"];

/** An address as one string, so two can be compared. Empty when it asks for nothing. */
export function addressKey(address: Address): string {
  return KEYS.flatMap((key) => (oneOf(address[key]) ? [`${key}=${encodeURIComponent(oneOf(address[key]))}`] : [])).join("&");
}

/**
 * The search screen stays open once visited, so its address changes in two
 * ways: the screen wrote it, or a link or the browser's Back brought another.
 * `ours` holds the address last seen and those written since. A bare address,
 * as the navigation has, asks for nothing: the search that was there stays.
 */
export function addressMoved(ours: string[], now: string): { ours: string[]; does: "nothing" | "follow" | "restore" } {
  const at = ours.indexOf(now);
  if (at !== -1) return { ours: ours.slice(at), does: "nothing" };
  return { ours: [now], does: now === "" ? "restore" : "follow" };
}

/** Whether anything is narrowed. Two dates with neither filled in narrows nothing. */
export function anyFilter(filters: SearchFilters): boolean {
  const { q: _q, ...rest } = addressOf("", filters);
  return Object.values(rest).some((part) => part !== undefined);
}

/** What to ask the journal; null when there is nothing to look for. "This month" is the whole month `today` is in. */
export function searchPath(query: string, filters: SearchFilters, today: string): string | null {
  const words = query.trim();
  if (!words && !anyFilter(filters)) return null;
  const year = today.slice(0, 4);
  const month = monthDays(today.slice(0, 7));
  const days = {
    any: { from: null, to: null },
    month: { from: month.first, to: month.last },
    year: { from: `${year}-01-01`, to: `${year}-12-31` },
    dates: datesOf(filters),
  }[filters.when];
  const parts: [string, string | number | null][] = [["kind", filters.kind], ["from", days.from], ["to", days.to], ["entity", filters.entity]];
  return `/api/search?q=${encodeURIComponent(words)}${parts.map(([name, value]) => (value ? `&${name}=${value}` : "")).join("")}`;
}

function whenText(filters: SearchFilters): string | null {
  if (filters.when === "month") return "this month";
  if (filters.when === "year") return "this year";
  if (filters.when === "any") return null;
  const { from, to } = datesOf(filters);
  if (from && to) return from === to ? dayAndMonth(from) : `${dayAndMonth(from)} to ${dayAndMonth(to)}`;
  return from ? `from ${dayAndMonth(from)}` : to ? `until ${dayAndMonth(to)}` : null;
}

/** What is on, in a phrase: "Voice, this year, Dana". Empty when nothing is. */
export function filterSummary(filters: SearchFilters, name: string | null): string {
  const when = whenText(filters);
  const parts = [
    filters.kind && KIND_LABELS[filters.kind],
    // Only the wording opens with a capital; a name keeps its own ("iPad").
    when && (filters.kind ? when : when.charAt(0).toUpperCase() + when.slice(1)),
    filters.entity && (name ?? (filters.kind || when ? "one name" : "One name")),
  ];
  return parts.filter(Boolean).join(", ");
}

/** The line under the search field, for what is on the screen; null before anything was looked for. */
export function statusText(shown: { query: string; filtered: boolean; count: number } | null): string {
  if (!shown) return "Words, names, or what a moment was about.";
  const { query, filtered, count } = shown;
  if (count === 0) return query ? `Nothing mentions "${query}"${filtered ? " with this filter" : ""}.` : "Nothing fits this filter.";
  if (count === 1) return "1 moment";
  if (query) return `${count} moments`;
  return count >= SEARCH_LIMIT ? `The newest ${count} moments` : `${count} moments, newest first`;
}
