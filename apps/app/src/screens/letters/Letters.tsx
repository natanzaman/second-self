import type { Letter, LetterList } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, View } from "react-native";
import { api, OfflineError } from "../../lib/api";
import { dayAndMonth, toISODate } from "../../lib/dates";
import { useForeground } from "../../lib/useForeground";
import { Button, LinkText, Notice } from "../../ui/controls";
import { Screen, ScreenTitle, Section, useGo } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { Envelope } from "./Envelope";

/** Letters to a later self: the ones that can be opened, the ones still sealed, and the ones read. */
export function Letters() {
  const go = useGo();
  const router = useRouter();
  const [data, setData] = useState<LetterList | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(() => {
    let alive = true;
    api<LetterList>("/api/letters")
      .then((next) => {
        if (!alive) return;
        setData(next);
        setProblem(null);
      })
      .catch((error) => alive && setProblem(error instanceof OfflineError ? "No connection. Your letters will load when you're back online." : "Your letters couldn't be loaded."));
    return () => {
      alive = false;
    };
  }, []);
  useFocusEffect(load);
  // Back from the background (or a hidden browser tab): a letter's day may have come.
  useForeground(load);

  const row = (letter: Letter) => <LetterRow key={letter.id} letter={letter} today={data!.today} onOpen={() => router.push(`/letters/${letter.id}`)} />;

  return (
    <Screen>
      <LinkText variant="small" soft label="Back to look back" onPress={() => go("/look-back")} style={{ alignSelf: "flex-start", marginBottom: 24 }} />
      <ScreenTitle>Letters to later</ScreenTitle>
      {problem && (
        <Notice style={{ marginVertical: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}
      <Button label="Write a letter" testID="new-letter" onPress={() => router.push("/letters/new")} style={{ marginTop: 8, marginBottom: 28 }} />

      {data && data.ready.length + data.sealed.length + data.opened.length === 0 && (
        <T soft testID="letters-empty">
          No letters yet. One you write here stays sealed until the day you choose.
        </T>
      )}
      {data && data.ready.length > 0 && (
        <Section title="Ready to open">
          <View style={{ gap: 18 }}>{data.ready.map(row)}</View>
        </Section>
      )}
      {data && data.sealed.length > 0 && (
        <Section title="Sealed">
          <View style={{ gap: 18 }}>{data.sealed.map(row)}</View>
        </Section>
      )}
      {data && data.opened.length > 0 && (
        <Section title="Opened">
          <View style={{ gap: 18 }}>{data.opened.map(row)}</View>
        </Section>
      )}
    </Screen>
  );
}

function LetterRow({ letter, today, onOpen }: { letter: Letter; today: string; onOpen(): void }) {
  const state = letter.opened_at ? "opened" : letter.open_on <= today ? "ready" : "sealed";
  return (
    <Pressable
      accessibilityRole="link"
      testID={`letter-${state}`}
      onPress={onOpen}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 16, minHeight: 44, opacity: pressed ? 0.7 : 1 })}
    >
      <Envelope width={64} opened={state === "opened"} />
      <View style={{ flex: 1, gap: 2 }}>
        <T weight="medium">Written {dayAndMonth(letter.sealed_on)}</T>
        <T variant="small" soft>
          {letter.opened_at ? `Opened ${dayAndMonth(toISODate(new Date(letter.opened_at)))}` : letter.open_on === today ? "Its day is today" : `${state === "ready" ? "Its day was" : "Opens"} ${dayAndMonth(letter.open_on)}`}
        </T>
        {letter.body && (
          <T variant="readingSmall" soft numberOfLines={1}>
            {letter.body}
          </T>
        )}
      </View>
    </Pressable>
  );
}
