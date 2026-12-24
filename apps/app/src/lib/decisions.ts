import type { Decision, DecisionVerdict } from "@second-self/shared";
import { addMonths, monthDays, monthOf } from "./tracks";

// What the Decisions screens work out and how they word it. Pure, so it is
// checked without a phone or a browser (test/decisions.test.ts).

/** How sure, in words, and the number each one is kept as. */
export const CONFIDENCE_CHOICES = [
  { value: "50", label: "Could go either way" },
  { value: "60", label: "Leaning" },
  { value: "75", label: "Fairly sure" },
  { value: "90", label: "Very sure" },
  { value: "99", label: "Almost certain" },
  { value: "none", label: "Leave it out" },
];

/** "Very sure (90%)"; the number alone when it is none of the choices; null when it was left out. */
export function confidenceText(confidence: number | null): string | null {
  if (confidence === null) return null;
  const choice = CONFIDENCE_CHOICES.find((one) => one.value === String(confidence));
  return choice ? `${choice.label} (${confidence}%)` : `${confidence}% sure`;
}

export const VERDICT_CHOICES: { value: DecisionVerdict; label: string }[] = [
  { value: "better", label: "Better than expected" },
  { value: "expected", label: "As expected" },
  { value: "worse", label: "Worse than expected" },
];

export const verdictText = (verdict: DecisionVerdict): string => VERDICT_CHOICES.find((one) => one.value === verdict)!.label;

export type ReviewChoice = "month" | "quarter" | "year" | "day" | "never";

export const REVIEW_CHOICES: { value: ReviewChoice; label: string }[] = [
  { value: "month", label: "In a month" },
  { value: "quarter", label: "In three months" },
  { value: "year", label: "In a year" },
  { value: "day", label: "On a day" },
  { value: "never", label: "Never" },
];

/** The same day of the month some months on, or that month's last day when it has no such day. */
export function dayAfterMonths(day: string, months: number): string {
  const month = addMonths(monthOf(day), months);
  const { last } = monthDays(month);
  const same = `${month}-${day.slice(8)}`;
  return same < last ? same : last;
}

/** The day a choice stands for, counted from today; `picked` is the day chosen for "On a day". */
export function reviewDay(choice: ReviewChoice, today: string, picked: string): string | null {
  if (choice === "never") return null;
  if (choice === "day") return picked;
  return dayAfterMonths(today, { month: 1, quarter: 3, year: 12 }[choice]);
}

/** Fewer than this many say nothing about how sure you tend to be. */
const CALIBRATION_MIN = 5;
/** Fewer than this many at one confidence say nothing about it. */
const SAME_CONFIDENCE_MIN = 3;

/**
 * One fact about how the decisions looked at again went, at the confidence used
 * most (the surer when two are even), or over all of them when none was used
 * often enough. Null until there are enough that say how sure.
 */
export function calibrationText(reviewed: Pick<Decision, "confidence" | "verdict">[]): string | null {
  const sure = reviewed.filter((one) => one.confidence !== null && one.verdict !== null);
  if (sure.length < CALIBRATION_MIN) return null;
  const counts = new Map<number, number>();
  for (const one of sure) counts.set(one.confidence!, (counts.get(one.confidence!) ?? 0) + 1);
  const [confidence, count] = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]!;
  const wentWell = (decisions: typeof sure) => decisions.filter((one) => one.verdict !== "worse").length;

  if (count < SAME_CONFIDENCE_MIN) return `Of ${sure.length} decisions where you said how sure you were, ${wentWell(sure)} went as expected or better.`;
  const well = wentWell(sure.filter((one) => one.confidence === confidence));
  return `When you were ${confidence}% sure, it went as expected or better ${well} ${well === 1 ? "time" : "times"} out of ${count}.`;
}
