import type { Entry, EntryList } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { api, OfflineError } from "../lib/api";
import { clockTime, duration, fromISODate, toISODate } from "../lib/dates";
import { entryDoing, heldBack, isPhoto } from "../lib/importedEntry";
import { answerOrder, reloadThrough } from "../lib/timelinePaging";
import { displayType, size, useTheme } from "../theme";
import { Button, LinkText, Notice } from "../ui/controls";
import { Screen, ScreenTitle, useGo, useWide } from "../ui/Shell";
import { Tap } from "../ui/Tap";
import { Mark, T } from "../ui/Text";
import { KIND_NAMES } from "./Capture";
import { Working } from "./Working";

export function entryStatus(entry: Pick<Entry, "status" | "kind" | "uncertain_count" | "ai" | "inputs">): { text: string; tone: "working" | "failed" | "check" } | null {
  if (entry.status === "saved" || entry.status === "processing") {
    return { text: entryDoing(entry), tone: "working" };
  }
  if (entry.status === "failed") return { text: "Needs another try", tone: "failed" };
  if (entry.uncertain_count > 0) return { text: `${entry.uncertain_count} ${entry.uncertain_count === 1 ? "word" : "words"} to check`, tone: "check" };
  return null;
}

function TopLinks({ onSearch, onMemories }: { onSearch(): void; onMemories(): void }) {
  const go = useGo();
  return (
    <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 18, marginBottom: 6 }}>
      <LinkText variant="small" label="Look back" onPress={() => go("/look-back")} />
      <LinkText variant="small" label="Search" onPress={onSearch} />
      <LinkText variant="small" label="Core memories" onPress={onMemories} />
    </View>
  );
}

export function Timeline() {
  const router = useRouter();
  const go = useGo();
  const wide = useWide();
  const theme = useTheme();
  const { colors } = theme;
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [focused, setFocused] = useState(false);
  const loaded = useRef(0);
  // A refresh never replaces the list while an earlier page is on its way, or with an answer from before that page landed.
  const paging = useRef(false);
  const [order] = useState(answerOrder);

  const load = useCallback(async () => {
    const asked = order.ask();
    try {
      // Refreshes keep however much of the timeline is already on screen.
      const page = await reloadThrough((limit, from) => api<EntryList>(`/api/entries?limit=${limit}${from ? `&cursor=${encodeURIComponent(from)}` : ""}`), loaded.current);
      if (paging.current || !order.accept(asked)) return;
      loaded.current = page.entries.length;
      setEntries(page.entries);
      setCursor(page.next_cursor);
      setProblem(null);
    } catch (error) {
      if (paging.current || !order.accept(asked)) return;
      setProblem(error instanceof OfflineError ? "No connection. The timeline will load when you're back online." : "The timeline couldn't be loaded.");
    }
  }, [order]);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      void load();
      return () => setFocused(false);
    }, [load]),
  );

  // While something is still being read, keep checking on it.
  const working = entries?.some((entry) => entry.status === "saved" || entry.status === "processing") ?? false;
  useEffect(() => {
    if (!working || !focused) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [working, focused, load]);

  async function more() {
    if (!cursor || paging.current) return;
    paging.current = true;
    setLoadingMore(true);
    try {
      const page = await api<EntryList>(`/api/entries?cursor=${encodeURIComponent(cursor)}`);
      order.supersede();
      setEntries((current) => [...(current ?? []), ...page.entries]);
      loaded.current += page.entries.length;
      setCursor(page.next_cursor);
    } catch {
      setProblem("Earlier entries couldn't be loaded. Check your connection.");
    } finally {
      paging.current = false;
      setLoadingMore(false);
    }
  }

  if (!entries) {
    return (
      <Screen>
        {/* Search is reached from here on a phone, so it stays even when the timeline can't load. */}
        {!wide && <TopLinks onSearch={() => go("/search")} onMemories={() => go("/memories")} />}
        {problem && (
          <Notice>
            <T>{problem}</T>
          </Notice>
        )}
      </Screen>
    );
  }

  if (entries.length === 0) {
    return (
      <Screen>
        {!wide && <TopLinks onSearch={() => go("/search")} onMemories={() => go("/memories")} />}
        <View style={{ flex: 1, justifyContent: "center" }}>
          <View style={{ maxWidth: 416, paddingVertical: 48 }}>
            <T accessibilityRole="header" weight="semibold" style={{ fontSize: size.h2, lineHeight: 29, letterSpacing: -0.36, marginBottom: 8 }}>
              Nothing here yet
            </T>
            <T soft>
              Every entry you talk, write, photograph or film lands here in date order. <LinkText label="Add the first one" onPress={() => router.navigate("/")} />
            </T>
          </View>
        </View>
      </Screen>
    );
  }

  const days = groupByDay(entries);
  let lastMonth = "";

  return (
    <Screen>
      {/* A wide screen has these in its rail; a phone reaches Search from here, and Core memories from here and from Today. */}
      {!wide && <TopLinks onSearch={() => go("/search")} onMemories={() => go("/memories")} />}
      <ScreenTitle>Timeline</ScreenTitle>
      {problem && (
        <Notice style={{ marginTop: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}
      {days.map(([day, dayEntries], index) => {
        const date = fromISODate(day);
        const month = date.toLocaleDateString(undefined, { month: "long", year: "numeric" });
        const heading = month !== lastMonth ? month : null;
        lastMonth = month;
        return (
          <View key={day}>
            {heading && (
              <T accessibilityRole="header" variant="lead" weight="semibold" style={{ marginTop: 36 }}>
                {heading}
              </T>
            )}
            <View
              testID="day"
              accessibilityLabel={date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}
              style={{ flexDirection: "row", gap: 16, paddingTop: heading ? 8 : 24, paddingBottom: 24, borderTopWidth: heading || index === 0 ? 0 : 1, borderColor: colors.line }}
            >
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 56 }}>
                <T style={displayType(theme, { fontSize: size.h1, lineHeight: size.h1, letterSpacing: -1 })}>{date.getDate()}</T>
                <T variant="small" soft style={{ marginTop: 5 }}>
                  {date.toLocaleDateString(undefined, { weekday: "short" })}
                </T>
              </View>
              <View style={{ flex: 1, gap: 24 }}>
                {dayEntries.map((entry) => (
                  <EntryRow key={entry.id} entry={entry} onOpen={() => router.navigate(`/entries/${entry.id}`)} />
                ))}
              </View>
            </View>
          </View>
        );
      })}
      {cursor && <Button quiet label="Show earlier entries" disabled={loadingMore} onPress={() => void more()} style={{ marginTop: 24 }} />}
    </Screen>
  );
}

export function EntryRow({ entry, onOpen }: { entry: Entry; onOpen(): void }) {
  const { colors } = useTheme();
  const status = entryStatus(entry);
  const length = entry.inputs.find((input) => input.duration_ms)?.duration_ms;
  const photos = entry.inputs.filter((input) => isPhoto(entry, input)).length;
  const pages = entry.inputs.filter((input) => input.kind === "image").length - photos;
  const extras = entry.inputs.filter((input) => input.role === "addition").length;
  // A page about last Tuesday, photographed today, has no meaningful time of day.
  const capturedThatDay = !!entry.occurred_at && toISODate(new Date(entry.occurred_at)) === entry.occurred_on;

  return (
    <Tap accessibilityRole="link" testID="entry-row" onPress={onOpen}>
      <View testID="entry-meta" style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 10 }}>
        <T variant="small" weight="semibold">
          {entry.kind === "photo" && heldBack(entry) ? "Photo" : KIND_NAMES[entry.kind]}
        </T>
        <T variant="small" soft>
          {capturedThatDay ? clockTime(entry.occurred_at) : `Added ${new Date(entry.uploaded_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`}
        </T>
        {length ? (
          <T variant="small" soft>
            {duration(length)}
          </T>
        ) : null}
        {photos > 1 && (
          <T variant="small" soft>
            {photos} photos
          </T>
        )}
        {pages > 1 && (
          <T variant="small" soft>
            {pages} pages
          </T>
        )}
        {entry.origin === "imported" && (
          <T variant="small" soft>
            Imported
          </T>
        )}
        {extras > 0 && (
          <T variant="small" soft>
            {extras === 1 ? "1 note added" : `${extras} notes added`}
          </T>
        )}
        {status?.tone === "check" && (
          <T variant="small">
            <Mark>{status.text}</Mark>
          </T>
        )}
        {status?.tone === "working" && <Working text={status.text} small />}
        {status?.tone === "failed" && (
          <T variant="small" weight="semibold" color={colors.alert}>
            {status.text}
          </T>
        )}
      </View>
      {entry.preview ? (
        <T variant="readingSmall" numberOfLines={3} testID="entry-preview" style={{ marginTop: 5 }}>
          {entry.preview}
        </T>
      ) : (
        status?.tone !== "working" && (
          <T variant="readingSmall" soft testID="entry-preview" style={{ marginTop: 5 }}>
            {heldBack(entry) ? "No words." : "No words yet."}
          </T>
        )
      )}
      {entry.labels && entry.labels.length > 1 && (
        <T variant="small" soft style={{ marginTop: 6 }}>
          {entry.labels.join(", ")}
        </T>
      )}
    </Tap>
  );
}

function groupByDay(entries: Entry[]): [string, Entry[]][] {
  const days = new Map<string, Entry[]>();
  for (const entry of entries) {
    const list = days.get(entry.occurred_on) ?? [];
    list.push(entry);
    days.set(entry.occurred_on, list);
  }
  return Array.from(days.entries());
}
