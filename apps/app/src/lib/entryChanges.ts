import type { EntryChanges, EntryTick, Suggestion, SuggestionProposal } from "@second-self/shared";
import { dayAndMonth, relativeDay, weekday } from "./dates";

// What an entry ticked or closed by itself, and the done checks it left to
// confirm: the lines the "From what you just said" sheet, the inbox and the
// track screen say. Pure, so it is checked without a phone or a browser
// (test/entryChanges.test.ts).

/** "today", "yesterday", or "on Monday 30 November". */
export function dayWords(day: string): string {
  const relative = relativeDay(day);
  return relative ? relative.toLowerCase() : `on ${weekday(day)} ${dayAndMonth(day)}`;
}

const amountText = (amount: number | null | undefined, unit?: string | null) => (amount == null ? "" : ` (${amount}${unit ? ` ${unit}` : ""})`);

/** One thing the entry did by itself, as a line: "Marked Gym today". */
export function tickLine(tick: Pick<EntryTick, "kind" | "title" | "day" | "state" | "amount">): string {
  if (tick.kind === "task") return `Closed the task “${tick.title}”`;
  if (tick.kind === "event") return `Marked “${tick.title}” done`;
  const day = tick.day ? ` ${dayWords(tick.day)}` : "";
  if (tick.state === "slipped") return `Marked a slip on ${tick.title}${day}`;
  return `Marked ${tick.title}${day}${amountText(tick.amount)}`;
}

/** The question a done check asks: "Mark Gym for yesterday?" */
export function checkQuestion(proposal: SuggestionProposal): string {
  const title = proposal.target_title ?? "it";
  if (proposal.target === "task") return `Close the task “${title}”?`;
  if (proposal.target === "event") return `Mark “${title}” done?`;
  const day = proposal.day ? ` for ${dayWords(proposal.day)}` : "";
  if (proposal.state === "slipped") return `Mark a slip on ${title}${day}?`;
  if (proposal.state === "kept") return `Count ${title} as kept${day}?`;
  return `Mark ${title}${day}${amountText(proposal.amount)}?`;
}

/** The changes with one done check as it now stands, every other line left as it is. */
export function replaceCheck(changes: EntryChanges, next: Suggestion): EntryChanges {
  return { ...changes, checks: changes.checks.map((check) => (check.id === next.id ? next : check)) };
}

/** What the changes now are, or how to get there from what they are when it is applied. */
export type ChangesUpdate = EntryChanges | ((current: EntryChanges) => EntryChanges);

/** The waiting entries with one entry's changes updated; a reply for an entry no longer waiting changes nothing. */
export function updateEntryChanges(queue: { entryId: number; changes: EntryChanges }[], entryId: number, next: ChangesUpdate): { entryId: number; changes: EntryChanges }[] {
  return queue.map((item) => (item.entryId === entryId ? { ...item, changes: typeof next === "function" ? next(item.changes) : next } : item));
}

/** Whether the sheet has anything to show: something still ticked, or a check to answer. */
export function worthShowing(changes: EntryChanges | null): boolean {
  return !!changes && (changes.ticks.some((tick) => !tick.undone) || changes.checks.length > 0);
}
