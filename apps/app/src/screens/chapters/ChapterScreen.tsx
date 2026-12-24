import type { ChapterDetail, ChapterResponse, Entry, EntryList } from "@second-self/shared";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { api, ApiError, OfflineError } from "../../lib/api";
import { addLater, byDay, entriesText, fullDay, totalsText, whenText } from "../../lib/chapters";
import { today as deviceToday, weekday } from "../../lib/dates";
import { useForeground } from "../../lib/useForeground";
import { displayType, size, useTheme } from "../../theme";
import { confirm } from "../../ui/confirm";
import { Button, LinkText, Notice, Row } from "../../ui/controls";
import { Screen, Section, useGo } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { EntryRows } from "../lookback/DayEntries";
import { failureText } from "../SuggestionBlock";

export function ChapterScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ChapterPage key={id} id={id} />;
}

/** One chapter: its days, how much was written in them, who and what came up, and its entries from the first. */
function ChapterPage({ id }: { id: string }) {
  const router = useRouter();
  const go = useGo();
  const theme = useTheme();
  const url = `/api/chapters/${encodeURIComponent(id)}`;
  const [detail, setDetail] = useState<ChapterDetail | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [moreProblem, setMoreProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loaded = useRef(0);
  // Which answer still counts: a page asked for before the chapter was read again is not added to it.
  const ticket = useRef(0);
  const changing = useRef(false);
  // Two taps in one frame both see `loadingMore` as false; this does not wait for a render.
  const adding = useRef(false);

  const page = useCallback((after: string | null) => api<EntryList>(`${url}/entries${after ? `?cursor=${encodeURIComponent(after)}` : ""}`), [url]);

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    adding.current = false;
    setLoadingMore(false);
    try {
      const [next, first] = await Promise.all([api<ChapterDetail>(url), page(null)]);
      // Coming back keeps however much of the chapter was already on screen.
      const found = [...first.entries];
      let after = first.next_cursor;
      while (after && found.length < loaded.current && mine === ticket.current) {
        const later = await page(after);
        found.push(...later.entries);
        after = later.next_cursor;
      }
      if (mine !== ticket.current) return;
      loaded.current = found.length;
      setDetail(next);
      setEntries(addLater([], found));
      setCursor(after);
      setProblem(null);
      setMoreProblem(null);
    } catch (error) {
      if (mine !== ticket.current) return;
      setProblem(error instanceof ApiError && error.status === 404 ? "This chapter doesn't exist." : error instanceof OfflineError ? "No connection. This chapter will load when you're back online." : "This chapter couldn't be loaded.");
    }
  }, [page, url]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  useForeground(() => void load());

  async function more() {
    if (!cursor || adding.current) return;
    adding.current = true;
    const mine = ticket.current;
    setLoadingMore(true);
    setMoreProblem(null);
    try {
      const later = await page(cursor);
      if (mine !== ticket.current) return;
      setEntries((current) => addLater(current, later.entries));
      loaded.current += later.entries.length;
      setCursor(later.next_cursor);
    } catch {
      if (mine === ticket.current) setMoreProblem("Later entries couldn't be loaded. Check your connection.");
    } finally {
      if (mine === ticket.current) {
        adding.current = false;
        setLoadingMore(false);
      }
    }
  }

  async function setArchived(archived: boolean) {
    if (changing.current) return;
    changing.current = true;
    setBusy(true);
    try {
      if (archived && !(await confirm("Archive this chapter? It leaves the list and can be brought back. Its entries stay where they are.", "Archive"))) return;
      const { chapter } = await api<ChapterResponse>(`${url}/${archived ? "archive" : "unarchive"}`, { method: "POST" });
      setDetail((current) => current && { ...current, chapter });
      // Read again, so an answer already on its way from before the change does not undo it on screen.
      void load();
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      changing.current = false;
      setBusy(false);
    }
  }

  const back = (
    <Row style={{ columnGap: 18, rowGap: 4, marginBottom: 24 }}>
      <LinkText variant="small" soft label="Back to look back" onPress={() => go("/look-back")} />
      <LinkText variant="small" soft label="All chapters" onPress={() => router.dismissTo("/chapters")} />
    </Row>
  );
  const notice = problem && (
    <Notice style={{ marginTop: detail ? 16 : 0 }}>
      <T>{problem}</T>
    </Notice>
  );

  if (!detail) {
    return (
      <Screen>
        {back}
        {notice}
      </Screen>
    );
  }

  const { chapter, mentioned } = detail;

  return (
    <Screen>
      {back}
      <T accessibilityRole="header" testID="chapter-title" style={displayType(theme, { fontSize: size.h1, lineHeight: 38, letterSpacing: -0.64 })}>
        {chapter.title}
      </T>
      <T soft testID="chapter-when" style={{ marginTop: 6 }}>
        {/* The journal does not send its today with one chapter, so an open one's length counts to this device's. */}
        {whenText(chapter, deviceToday())}
      </T>
      {chapter.archived && (
        <Notice style={{ marginTop: 16 }}>
          <T>
            This chapter is archived. It is kept, but left out of the list. <LinkText label="Bring it back" disabled={busy} onPress={() => void setArchived(false)} />
          </T>
        </Notice>
      )}
      {notice}
      {chapter.note && (
        <T variant="reading" testID="chapter-note" style={{ marginTop: 18 }}>
          {chapter.note}
        </T>
      )}
      <T variant="small" soft testID="chapter-totals" style={{ marginTop: 18 }}>
        {totalsText({ entries: chapter.entries, days: detail.days, words: detail.words })}
      </T>
      <Row style={{ gap: 18, marginTop: 14, marginBottom: 28 }}>
        <LinkText variant="small" testID="edit-chapter" label="Edit" onPress={() => router.push(`/chapters/new?id=${chapter.id}`)} />
        {!chapter.archived && <LinkText variant="small" testID="archive-chapter" label="Archive" disabled={busy} onPress={() => void setArchived(true)} />}
      </Row>

      {mentioned.length > 0 && (
        <Section title="Who and what came up">
          <View testID="chapter-mentioned" style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 20, rowGap: 8 }}>
            {mentioned.map((one) => (
              <View key={one.id} style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
                <LinkText label={one.name} accessibilityLabel={`${one.name}, in ${entriesText(one.entries)}`} onPress={() => router.navigate(`/people/${one.id}`)} />
                <T variant="small" soft accessibilityElementsHidden importantForAccessibility="no" aria-hidden>
                  {one.entries.toLocaleString()}
                </T>
              </View>
            ))}
          </View>
        </Section>
      )}

      {entries.length > 0 && (
        <Section title="Its entries">
          <View style={{ gap: 28 }}>
            {byDay(entries).map((day) => (
              <View key={day.date} testID="chapter-day" style={{ gap: 12 }}>
                <T accessibilityRole="header" variant="small" weight="semibold">
                  {weekday(day.date)}, {fullDay(day.date)}
                </T>
                <EntryRows entries={day.entries} />
              </View>
            ))}
          </View>
          {moreProblem && (
            <Notice style={{ marginTop: 20 }}>
              <T variant="small">{moreProblem}</T>
            </Notice>
          )}
          {cursor && <Button quiet testID="later-entries" label="Show later entries" disabled={loadingMore} onPress={() => void more()} style={{ marginTop: 24 }} />}
        </Section>
      )}
    </Screen>
  );
}
