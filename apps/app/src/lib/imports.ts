import type { ImportEstimate, ImportFound, ImportSource, JournalImport } from "@second-self/shared";
import { dayAndMonth } from "./dates";

// What the import page shows, worked out from the import the server describes.
// Pure, so all of it is tested without a screen.

export const SOURCE_NAMES: Record<ImportSource, string> = { day_one: "Day One", apple_journal: "Apple Journal" };

/** What the page shows for an import. */
export type ImportStep = "uploading" | "scanning" | "scan_failed" | "found" | "saving" | "save_failed" | "saved" | "undone";

export function stepOf(one: Pick<JournalImport, "status" | "found" | "undone_at">): ImportStep {
  if (one.undone_at) return "undone";
  if (one.status === "failed") return one.found ? "save_failed" : "scan_failed";
  if (one.status === "scanned") return "found";
  return one.status;
}

/** Whether the page shows the reading with AI: once all are saved, and while it goes on beside another save. */
export function showsReading(one: JournalImport): boolean {
  const step = stepOf(one);
  return step === "saved" || (step !== "undone" && one.reading?.state === "reading");
}

/** How long to wait before asking again, or null when nothing moves by itself. */
export function pollEvery(one: JournalImport): number | null {
  const step = stepOf(one);
  if (step === "scanning") return 1500;
  if (step === "saving") return 2000;
  if (!showsReading(one)) return null;
  if (one.reading?.state === "reading") return 4000;
  // Entries already under way when it was paused still finish.
  if (one.reading?.state === "paused") return 15_000;
  return null;
}

/** The import to show on arriving: one that is running, else one waiting for him, else none. */
export function firstToShow(imports: JournalImport[]): number | null {
  const running = imports.find((one) => ["scanning", "saving"].includes(stepOf(one)) || (stepOf(one) === "saved" && one.reading?.state === "reading"));
  const waiting = imports.find((one) => ["found", "scan_failed", "save_failed"].includes(stepOf(one)) || (stepOf(one) === "saved" && one.reading?.state === "paused"));
  return (running ?? waiting)?.id ?? null;
}

/** The import the address asks for (/import?id=12), or null. */
export function idAsked(id: string | string[] | undefined): number | null {
  const text = Array.isArray(id) ? id[0] : id;
  return text && /^\d+$/.test(text) ? Number(text) : null;
}

/** What to have open once the list is here: the import asked for, else the one open now, else the one to show on arriving. */
export function toOpen(imports: JournalImport[], now: number | "new" | null, asked: number | null): number | "new" {
  const here = (id: number) => imports.some((one) => one.id === id);
  if (asked !== null && here(asked)) return asked;
  if (now === null) return firstToShow(imports) ?? "new";
  return now === "new" || here(now) ? now : "new";
}

/** Only before anything was saved, and not while a job runs. */
export function canForget(one: JournalImport): boolean {
  const step = stepOf(one);
  return one.saved === 0 && (step === "found" || step === "scan_failed" || step === "save_failed");
}

/** Puts a fresh answer in the list: in its place, or first when it is new. */
export function withImport(imports: JournalImport[], one: JournalImport): JournalImport[] {
  return imports.some((other) => other.id === one.id) ? imports.map((other) => (other.id === one.id ? one : other)) : [one, ...imports];
}

// --- plain words --------------------------------------------------------------------

export function counted(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

export const entriesText = (count: number) => counted(count, "entry", "entries");

/** "3 photos, 1 recording", leaving out what there is none of. */
export function filesText(found: Pick<ImportFound, "photos" | "recordings" | "films">): string {
  const parts = [
    [found.photos, "photo"],
    [found.recordings, "recording"],
    [found.films, "film"],
  ] as const;
  return parts
    .filter(([count]) => count > 0)
    .map(([count, name]) => counted(count, name))
    .join(", ");
}

export function sizeText(bytes: number): string {
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  // Compared as it will read, so nothing reads "1024 MB".
  while (Math.round(value) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (bytes <= 0) return "0 KB";
  if (unit === 0) return `${Math.max(1, Math.round(value))} KB`;
  const tenths = value.toFixed(1);
  return `${Number(tenths) < 10 ? tenths : Math.round(value)} ${units[unit]}`;
}

export function spanText(first: string | null, last: string | null): string {
  if (!first || !last) return "";
  return first === last ? dayAndMonth(first) : `${dayAndMonth(first)} to ${dayAndMonth(last)}`;
}

export function fractionOf(done: number, of: number): number {
  return of > 0 ? Math.min(1, Math.max(0, done / of)) : 0;
}

/** Why it cannot be saved here, or null. */
export function roomProblem(found: Pick<ImportFound, "needed_bytes" | "room_bytes">): string | null {
  if (found.room_bytes === null || found.needed_bytes <= found.room_bytes) return null;
  return `Its files need ${sizeText(found.needed_bytes)} and the journal has room for ${sizeText(found.room_bytes)}. Export a shorter range and bring that in.`;
}

/** One line for an import in the list at the bottom. */
export function pastText(one: JournalImport): { name: string; state: string } {
  const name = [one.source ? SOURCE_NAMES[one.source] : one.filename, one.found && entriesText(one.found.entries)].filter(Boolean).join(", ");
  switch (stepOf(one)) {
    case "uploading":
      return { name, state: "Not sent yet" };
    case "scanning":
      return { name, state: "Being looked through" };
    case "scan_failed":
      return { name, state: "Couldn't be looked through" };
    case "found":
      return { name, state: "Not saved yet" };
    case "saving":
      return { name, state: "Being saved" };
    case "save_failed":
      return { name, state: "Saving stopped" };
    case "undone":
      return { name, state: "Undone" };
    case "saved":
      if (one.reading?.state === "reading") return { name, state: "Being read with AI" };
      if (one.reading?.state === "paused") return { name, state: "Reading paused" };
      return { name, state: one.failed > 0 ? `Saved, except ${one.failed.toLocaleString()}` : "Saved" };
  }
}

// --- money --------------------------------------------------------------------------

/** Whole dollars without cents: "$30", "$3.20". Anything under a cent says so. */
export function dollars(amount: number): string {
  const cents = Math.round(amount * 100);
  if (amount > 0 && cents === 0) return "less than $0.01";
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** An estimate always says it is one. */
export function aboutDollars(amount: number): string {
  return amount > 0 && amount < 0.01 ? "less than $0.01" : `about ${dollars(amount)}`;
}

/** Kept back for new entries: reading shares the month's budget with them. */
const KEPT_BACK_USD = 5;
/** The most one request may allow (readImportRequest). */
const MOST_USD = 1000;

/** The highest limit offered by itself. Never over what is left, which the server refuses. */
export function offeredMost(left: number | null): number {
  if (left === null) return MOST_USD;
  if (left <= 0) return 0;
  // Down to the cent, so rounding never asks for more than there is.
  const whole = Math.floor(left * 100 + 1e-6) / 100;
  return Math.min(MOST_USD, whole, Math.max(1, whole - KEPT_BACK_USD));
}

type Years = ImportEstimate["years"];

/** All the years when they fit what may be spent, else the newest that do; at least the newest. */
export function defaultYears(years: Years, left: number | null): number[] {
  const most = offeredMost(left);
  const picked: number[] = [];
  let sum = 0;
  for (const one of [...years].sort((a, b) => b.year - a.year)) {
    sum += one.estimate_usd;
    if (picked.length > 0 && sum > most + 1e-6) break;
    picked.push(one.year);
  }
  return picked;
}

export function selection(years: Years, picked: number[]): { years: number[]; entries: number; estimate: number } {
  const chosen = years.filter((one) => picked.includes(one.year));
  return {
    years: chosen.map((one) => one.year),
    entries: chosen.reduce((sum, one) => sum + one.entries, 0),
    estimate: chosen.reduce((sum, one) => sum + one.estimate_usd, 0),
  };
}

/** The estimate rounded up to the next dollar, within what may be offered. */
export function defaultLimit(estimate: number, left: number | null): number {
  return Math.min(Math.max(1, Math.ceil(estimate - 1e-6)), offeredMost(left));
}

/** The limit as typed: "30", "$30", "30.50" or "30,50". Null when it is not an amount. */
export function readLimit(text: string): number | null {
  const match = /^\$?\s*(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  return Number(`${match[1]}.${match[2] ?? "0"}`);
}

/** Why this limit cannot be used, or null. */
export function limitProblem(limit: number | null, left: number | null): string | null {
  if (left !== null && left <= 0) return "Nothing is left of this month's AI budget. You can read them next month.";
  if (limit === null) return "Type an amount in dollars, like 10 or 10.50.";
  if (limit <= 0) return "The limit has to be more than $0.";
  if (limit > MOST_USD) return `The most you can allow at once is ${dollars(MOST_USD)}.`;
  if (left !== null && limit > left + 1e-9) return `That is more than the ${dollarsDown(left)} left of this month's AI budget.`;
  return null;
}

/** What is left, never rounded up to more than there is. */
export function dollarsDown(amount: number): string {
  return dollars(Math.max(0, Math.floor(amount * 100 + 1e-6) / 100));
}
