import type { RandomDay } from "@second-self/shared";
import { useState } from "react";
import { View } from "react-native";
import { api, OfflineError } from "../../lib/api";
import { dayAndMonth, weekday } from "../../lib/dates";
import { Button, Notice } from "../../ui/controls";
import { Section } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { DayEntries } from "./DayEntries";

/** A day picked out of the whole journal, when asked for. */
export function RandomDayBlock({ version }: { version: number }) {
  // The version it was picked at: the day is read again once the screen is come back to.
  const [picked, setPicked] = useState<(RandomDay & { version: number }) | null>(null);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const day = picked?.day;
  // "No day is old enough" is only so until the screen is come back to; then it can be asked again.
  const none = !!picked && !day && picked.version === version;

  async function ask() {
    setAsking(true);
    try {
      const next = await api<RandomDay>(`/api/look-back/random${day ? `?not=${day.date}` : ""}`);
      setPicked({ ...next, version });
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof OfflineError ? "No connection. Try again when you're back online." : "A day couldn't be picked. Try again.");
    } finally {
      setAsking(false);
    }
  }

  return (
    <Section title="A day at random">
      {problem && (
        <Notice style={{ marginBottom: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}
      {none ? (
        <T soft>No day is old enough yet. Come back in a few weeks.</T>
      ) : (
        <>
          {day && (
            <View testID="look-back-random" style={{ gap: 14, marginBottom: 20 }}>
              <T accessibilityRole="header" weight="semibold">
                {`${weekday(day.date)}, ${dayAndMonth(day.date)}`}
              </T>
              <DayEntries key={`${day.date} ${picked!.version}`} date={day.date} version={version} initial={day.entries} />
            </View>
          )}
          <Button quiet label={day ? "Another day" : "Show me a day"} disabled={asking} onPress={() => void ask()} />
        </>
      )}
    </Section>
  );
}
