import { View } from "react-native";
import { dayAndMonth, today } from "../../lib/dates";
import { REVIEW_CHOICES, reviewDay, type ReviewChoice } from "../../lib/decisions";
import { useTheme } from "../../theme";
import { Choices } from "../../ui/controls";
import { DateField } from "../../ui/DateField";
import { T } from "../../ui/Text";

export interface ReviewPick {
  choice: ReviewChoice;
  /** The day for "On a day". */
  picked: string;
}

/** What the picker starts on for a day already set. */
export function pickFor(day: string | null): ReviewPick {
  return day ? { choice: "day", picked: day } : { choice: "never", picked: reviewDay("month", today(), "")! };
}

/** When to look at a decision again: a few usual waits, a day of your own, or never. */
export function ReviewPicker({ value, onChange }: { value: ReviewPick; onChange(value: ReviewPick): void }) {
  const day = reviewDay(value.choice, today(), value.picked);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ marginLeft: -10 }}>
        <Choices small label="When to look at it again" options={REVIEW_CHOICES} value={value.choice} onChange={(choice) => onChange({ ...value, choice })} />
      </View>
      {value.choice === "day" ? (
        <DateField allowFuture value={value.picked} onChange={(picked) => onChange({ ...value, picked })} label="The day to look at it again">
          <DayText day={value.picked} />
        </DateField>
      ) : (
        <T variant="small" soft testID="decision-review-day">
          {day ? `On ${dayAndMonth(day)}.` : "You can still say how it turned out whenever you like."}
        </T>
      )}
    </View>
  );
}

/** A day that can be pressed to choose another. */
export function DayText({ day }: { day: string }) {
  const { colors } = useTheme();
  return (
    <T weight="medium" style={{ textDecorationLine: "underline", textDecorationColor: colors.line, paddingVertical: 4 }}>
      {dayAndMonth(day)}
    </T>
  );
}
