import type { ChapterList, Listen as ListenPage } from "@second-self/shared";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { api, OfflineError } from "../../lib/api";
import { dayAndMonth, today } from "../../lib/dates";
import { joined, listenPath, rangeFor, summary, type Stretch } from "../../lib/listen";
import { useOutbox } from "../../lib/outbox/useOutbox";
import { useTheme } from "../../theme";
import { Choices, LinkText, Notice, Row } from "../../ui/controls";
import { DateField } from "../../ui/DateField";
import { Screen, ScreenTitle, useGo } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { Player } from "./Player";

/** The recordings of some days, heard one after another. */
export function Listen() {
  const go = useGo();
  const now = today();
  const [stretch, setStretch] = useState<Stretch>("month");
  const [days, setDays] = useState(() => ({ from: `${now.slice(0, 7)}-01`, to: now }));
  const [chapters, setChapters] = useState<ChapterList["chapters"]>([]);
  const [chapterId, setChapterId] = useState<string | null>(null);
  const [shown, setShown] = useState<{ path: string; list: ListenPage } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [stuck, setStuck] = useState<string | null>(null);
  const recording = useOutbox().some((item) => item.state === "recording");
  const ticket = useRef(0);
  const fetching = useRef(false);
  // Once something has been played, coming back keeps the place instead of loading again.
  const played = useRef<string | null>(null);

  const chapter = chapters.find((one) => String(one.id) === chapterId) ?? null;
  const range = rangeFor(stretch, now, days, chapter);
  const path = range && listenPath(range);
  const list = shown && shown.path === path ? shown.list : null;

  const load = useCallback(async () => {
    if (!path || played.current === path) return;
    const mine = ++ticket.current;
    fetching.current = false;
    played.current = null;
    try {
      const read = await api<ListenPage>(path);
      if (mine !== ticket.current || played.current === path) return;
      setShown({ path, list: read });
      setProblem(null);
      setStuck(null);
    } catch (error) {
      if (mine === ticket.current) setProblem(error instanceof OfflineError ? "No connection. Your recordings will load when you're back online." : "Your recordings couldn't be loaded.");
    }
  }, [path]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  useFocusEffect(
    useCallback(() => {
      // Without them the other ways to choose still work.
      api<ChapterList>("/api/chapters")
        .then((read) => setChapters(read.chapters.filter((one) => one.starts_on <= read.today)))
        .catch(() => undefined);
    }, []),
  );

  const cursor = list?.next_cursor ?? null;
  const more = useCallback(async () => {
    if (!range || !cursor || fetching.current) return;
    const mine = ticket.current;
    fetching.current = true;
    setStuck(null);
    try {
      const read = await api<ListenPage>(listenPath(range, cursor));
      if (mine !== ticket.current) return;
      setShown((current) => {
        if (!current) return current;
        const items = joined(current.list.items, read.items);
        // Counted again at the end, in case an entry was archived or moved meanwhile.
        return { ...current, list: { ...read, items, count: read.next_cursor ? read.count : items.length } };
      });
    } catch (error) {
      if (mine === ticket.current) setStuck(error instanceof OfflineError ? "No connection. The next ones will load when you're back online." : "The next ones couldn't be loaded.");
    } finally {
      if (mine === ticket.current) fetching.current = false;
    }
  }, [range?.from, range?.to, cursor]);

  const options: { value: Stretch; label: string }[] = [
    { value: "month", label: "This month" },
    { value: "lastMonth", label: "Last month" },
    { value: "year", label: "This year" },
    ...(chapters.length > 0 ? [{ value: "chapter" as const, label: "A chapter" }] : []),
    { value: "days", label: "Two dates" },
  ];

  return (
    <Screen>
      <LinkText variant="small" soft label="Back to look back" onPress={() => go("/look-back")} style={{ alignSelf: "flex-start", marginBottom: 24 }} />
      <ScreenTitle>Listen back</ScreenTitle>
      <T soft style={{ marginBottom: 20 }}>
        Your recordings one after another, oldest first.
      </T>

      <Choices
        small
        label="Which recordings"
        value={stretch}
        onChange={(value) => {
          setStretch(value);
          setProblem(null);
          if (value === "chapter" && !chapter) setChapterId(String(chapters[0]!.id));
        }}
        options={options}
      />
      {stretch === "chapter" && (
        <View style={{ marginTop: 10 }}>
          <Choices small label="Which chapter" value={chapterId ?? ""} onChange={setChapterId} options={chapters.map((one) => ({ value: String(one.id), label: one.title }))} />
        </View>
      )}
      {stretch === "days" && (
        <Row style={{ marginTop: 16, columnGap: 28 }}>
          <Day title="From" value={days.from} onChange={(from) => setDays((current) => ({ ...current, from }))} />
          <Day title="To" value={days.to} onChange={(to) => setDays((current) => ({ ...current, to }))} />
        </Row>
      )}
      {!range && (
        <T variant="small" soft style={{ marginTop: 14 }}>
          {stretch === "days" ? "The first day comes after the last." : "Choose a chapter."}
        </T>
      )}

      {problem && (
        <Notice style={{ marginTop: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}
      {list && (
        <T testID="listen-summary" soft={list.count === 0} weight={list.count > 0 ? "medium" : undefined} style={{ marginTop: 20 }}>
          {list.count === 0 ? "No recordings in these days." : summary(list.count, list.total_ms)}
        </T>
      )}
      {list && list.items.length > 0 && (
        <Player
          key={path}
          list={list}
          stuck={stuck}
          recording={recording}
          onMore={more}
          onPlayed={() => {
            played.current = path;
          }}
        />
      )}
    </Screen>
  );
}

function Day({ title, value, onChange }: { title: string; value: string; onChange(date: string): void }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: 2 }}>
      <T variant="small" soft>
        {title}
      </T>
      <DateField inline value={value} label={title === "From" ? "First day to hear" : "Last day to hear"} onChange={onChange}>
        <T weight="medium" style={{ textDecorationLine: "underline", textDecorationColor: colors.line }}>
          {dayAndMonth(value)}
        </T>
      </DateField>
    </View>
  );
}
