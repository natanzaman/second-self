import type { PartOfDay, ScheduleItem, Suggestion, SuggestionKind, SuggestionProposal } from "@second-self/shared";
import { fromISODate, today, toISODate } from "./dates";
import { checkQuestion } from "./entryChanges";
import { offerText } from "./trackOffer";

// How days and times of day are said in the interface: the way you would say
// them, with the year only when it is not this one.

const DAY_MS = 86_400_000;

/** "Today", "Tomorrow", "Yesterday", "Friday", or "Friday 4 December". */
export function dayText(iso: string): string {
  const date = fromISODate(iso);
  const days = Math.round((date.getTime() - fromISODate(today()).getTime()) / DAY_MS);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  if (days > 1 && days < 7) return date.toLocaleDateString(undefined, { weekday: "long" });
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: sameYear ? undefined : "numeric" });
}

/** "today's entry", "yesterday's entry", or "your entry on Tuesday 24 November". */
export function entryPhrase(iso: string): string {
  const day = dayText(iso);
  if (day === "Today") return "today's entry";
  if (day === "Yesterday") return "yesterday's entry";
  return `your entry on ${day}`;
}

/** "9:00 AM" from "09:00", in the device's own clock style. */
export function clockText(clock: string): string {
  const [hours, minutes] = clock.split(":").map(Number);
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export const PART_NAMES: Record<PartOfDay, string> = { morning: "Morning", afternoon: "Afternoon", evening: "Evening" };

/** "Tomorrow at 9:00 AM" for an instant. */
export function momentText(iso: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${dayText(toISODate(date))} at ${time}`;
}

/** The local day and clock time of an instant, for form fields. */
export function splitMoment(iso: string | null | undefined): { date: string | null; time: string | null } {
  if (!iso) return { date: null, time: null };
  const date = new Date(iso);
  return { date: toISODate(date), time: `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}` };
}

/** An instant from a local day and clock time. */
export function joinMoment(date: string, time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  const moment = fromISODate(date);
  moment.setHours(hours, minutes, 0, 0);
  return moment.toISOString();
}

/** When a schedule item happens within its day: "9:00 AM", "9:00 AM to 10:30 AM", "Morning", or nothing. */
export function slotText(item: Pick<ScheduleItem, "start_time" | "end_time" | "part_of_day">): string {
  if (item.start_time && item.end_time) return `${clockText(item.start_time)} to ${clockText(item.end_time)}`;
  if (item.start_time) return clockText(item.start_time);
  if (item.part_of_day) return PART_NAMES[item.part_of_day];
  return "";
}

export const SUGGESTION_NAMES: Record<SuggestionKind, string> = {
  task: "Task",
  goal: "Goal",
  reminder: "Reminder",
  schedule_block: "For your schedule",
  check_in: "Check-in",
  question: "Question",
  track: "Track",
  done_check: "Did you?",
};

/** What accepting a suggestion would set, as a short line. Empty when the title says it all. */
export function proposalText(kind: SuggestionKind, proposal: SuggestionProposal): string {
  if (kind === "task") return proposal.due_on ? `Due ${lowerFirst(dayText(proposal.due_on))}` : "No due date";
  if (kind === "reminder") {
    if (!proposal.remind_at) return "No time set yet";
    const when = lowerFirst(momentText(proposal.remind_at));
    return Date.parse(proposal.remind_at) <= Date.now() ? `Was for ${when}, which has passed` : `Reminds you ${when}`;
  }
  if (kind === "schedule_block") {
    const slot = slotText({ start_time: proposal.start_time ?? null, end_time: proposal.end_time ?? null, part_of_day: proposal.part_of_day ?? null });
    const day = proposal.date ? dayText(proposal.date) : "";
    return [day, day ? lowerFirst(slot) : slot].filter(Boolean).join(", ");
  }
  if (kind === "goal") return proposal.first_step ? `First step: ${proposal.first_step}` : "";
  if (kind === "track") return offerText(proposal);
  if (kind === "done_check") return checkQuestion(proposal);
  if (kind === "check_in") return "You were reminded of this a few times and didn't answer. What happened?";
  return "";
}

/** For the middle of a sentence: "today", "tomorrow", "morning", but "Friday" stays capitalised. */
export function lowerFirst(text: string): string {
  return /^(Today|Tomorrow|Yesterday|Morning|Afternoon|Evening)/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** What happened to a suggestion you have decided on. */
export function outcomeText(suggestion: Suggestion): string {
  if (suggestion.status === "dismissed") return "Dismissed";
  if (suggestion.status === "withdrawn") return "Withdrawn, because the entry it came from changed";
  if (suggestion.status !== "accepted") return "";
  if (suggestion.kind === "question" || suggestion.kind === "check_in") {
    const value = suggestion.decision?.value;
    const label = suggestion.proposal.options?.find((option) => option.value === value)?.label;
    return label ? `You answered: ${label}` : "Answered";
  }
  if (suggestion.kind === "goal") {
    const kept = suggestion.result?.task_id ? "Kept as a goal, with its first step in your tasks" : "Kept as a goal";
    return suggestion.edited ? `${kept}, as you changed it` : kept;
  }
  if (suggestion.kind === "done_check") return suggestion.proposal.target === "track" ? "Marked" : "Marked done";
  if (suggestion.kind === "track") return suggestion.edited ? "Now tracking, as you changed it" : "Now tracking";
  const made = suggestion.kind === "task" ? "Added to your tasks" : suggestion.kind === "reminder" ? "Reminder set" : "Added to your schedule";
  return suggestion.edited ? `${made}, with your changes` : made;
}
