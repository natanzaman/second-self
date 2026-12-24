import type { LookBackYear, OnThisDay } from "@second-self/shared";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { api, OfflineError } from "../lib/api";
import { dayAndMonth } from "../lib/dates";
import { inOrder } from "../lib/inOrder";
import { nearYears, spanText, summaryText } from "../lib/lookBack";
import { useForeground } from "../lib/useForeground";
import { LinkText, Notice } from "../ui/controls";
import { Screen, ScreenTitle, Section } from "../ui/Shell";
import { T } from "../ui/Text";
import { Shelf } from "./lookback/Shelf";
import { EntryRows } from "./lookback/DayEntries";
import { RandomDayBlock } from "./lookback/RandomDayBlock";
import { InkKey, YearGrid } from "./lookback/YearGrid";

const failure = (error: unknown, what: string) => (error instanceof OfflineError ? `No connection. ${what} will load when you're back online.` : `${what} couldn't be loaded.`);

/** Ways to meet old entries again: this day before, a day at random, and the year at a glance. It keeps no score. */
export function LookBack() {
  const [memories, setMemories] = useState<OnThisDay | null>(null);
  const [year, setYear] = useState<LookBackYear | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [yearProblem, setYearProblem] = useState<string | null>(null);
  /** Goes up each time the screen is come back to, so open days are read again. */
  const [version, setVersion] = useState(0);
  // The year asked for (null follows the journal's own year), and which answer still counts.
  const wanted = useRef<number | null>(null);
  const ticket = useRef(0);
  const [settle] = useState(inOrder);

  const loadYear = useCallback(async () => {
    const mine = ++ticket.current;
    try {
      const next = await api<LookBackYear>(`/api/look-back/year${wanted.current === null ? "" : `?year=${wanted.current}`}`);
      if (mine !== ticket.current) return;
      // Days still to come are blank, so they are not counted either.
      setYear({ ...next, days: next.days.filter((day) => day.date <= next.today) });
      setYearProblem(null);
    } catch (error) {
      if (mine === ticket.current) setYearProblem(failure(error, "The year"));
    }
  }, []);

  const load = useCallback(() => {
    setVersion((current) => current + 1);
    void loadYear();
    void settle(
      api<OnThisDay>("/api/look-back/today"),
      (next) => {
        setMemories(next);
        setProblem(null);
      },
      (error) => setProblem(failure(error, "This day")),
    );
  }, [loadYear, settle]);
  useFocusEffect(load);
  // Back from the background (or a hidden browser tab): today may be another day.
  useForeground(load);

  function show(next: number) {
    wanted.current = year && next === Number(year.today.slice(0, 4)) ? null : next;
    void loadYear();
  }

  const near = year && nearYears(year.years, year.year, Number(year.today.slice(0, 4)));

  return (
    <Screen>
      <ScreenTitle>Look back</ScreenTitle>
      <Shelf />
      {problem && (
        <Notice style={{ marginVertical: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}

      {memories && (
        <Section title="On this day">
          {memories.memories.length === 0 && <T soft>Nothing from this day in earlier weeks, months or years.</T>}
          <View style={{ gap: 28 }}>
            {memories.memories.map((memory) => (
              <View key={memory.date} testID="look-back-memory" style={{ gap: 12 }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 10 }}>
                  <T accessibilityRole="header" weight="semibold">
                    {spanText(memory.span)}
                  </T>
                  <T variant="small" soft>
                    {dayAndMonth(memory.date)}
                  </T>
                </View>
                <EntryRows entries={memory.entries} />
              </View>
            ))}
          </View>
        </Section>
      )}

      <RandomDayBlock version={version} />

      {(year || yearProblem) && (
        <Section title={year ? String(year.year) : undefined}>
          {yearProblem && (
            <Notice style={{ marginBottom: 16 }}>
              <T variant="small">{yearProblem}</T>
            </Notice>
          )}
          {year && near && (
            <>
              <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "baseline", gap: 16 }}>
                <T soft testID="look-back-summary">
                  {summaryText(year.days)}
                </T>
                <View style={{ flexDirection: "row", gap: 18 }}>
                  {near.previous !== null && <LinkText variant="small" label={String(near.previous)} accessibilityLabel={`Previous year, ${near.previous}`} onPress={() => show(near.previous!)} />}
                  {near.next !== null && <LinkText variant="small" label={String(near.next)} accessibilityLabel={`Next year, ${near.next}`} onPress={() => show(near.next!)} />}
                </View>
              </View>
              <YearGrid key={year.year} data={year} version={version} />
              <InkKey />
            </>
          )}
        </Section>
      )}
    </Screen>
  );
}
