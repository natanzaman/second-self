import type { Suggestion, SuggestionList } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { api, OfflineError } from "../lib/api";
import { setInboxCount } from "../lib/inbox";
import { useTheme } from "../theme";
import { Button, Disclosure, LinkText, Notice } from "../ui/controls";
import { Screen, ScreenTitle, useWide } from "../ui/Shell";
import { T } from "../ui/Text";
import { SuggestionBlock } from "./SuggestionBlock";

/**
 * The suggestion inbox. Your entries propose things here; nothing reaches your
 * tasks, schedule, reminders or tracks until you accept it.
 */
export function Inbox() {
  const router = useRouter();
  const wide = useWide();
  const { colors } = useTheme();
  const [rows, setRows] = useState<Suggestion[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [decided, setDecided] = useState<Suggestion[] | null>(null);
  const [decidedProblem, setDecidedProblem] = useState<string | null>(null);
  // Whether the earlier decisions have been opened, so coming back refreshes them in place.
  const opened = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async () => {
    try {
      const page = await api<SuggestionList>("/api/suggestions?status=pending&limit=30");
      setRows(page.suggestions);
      setCursor(page.next_cursor);
      setInboxCount(page.pending_count);
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof OfflineError ? "No connection. The inbox will load when you're back online." : "The inbox couldn't be loaded.");
    }
  }, []);

  const loadDecided = useCallback(async () => {
    try {
      const [accepted, dismissed] = await Promise.all([
        api<SuggestionList>("/api/suggestions?status=accepted&limit=30"),
        api<SuggestionList>("/api/suggestions?status=dismissed&limit=30"),
      ]);
      const all = [...accepted.suggestions, ...dismissed.suggestions];
      all.sort((a, b) => (b.decided_at ?? b.created_at).localeCompare(a.decided_at ?? a.created_at));
      setDecided(all);
      setDecidedProblem(null);
    } catch {
      setDecidedProblem("Your decisions couldn't be loaded. Check your connection.");
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (opened.current) void loadDecided();
      void load();
    }, [load, loadDecided]),
  );

  async function more() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await api<SuggestionList>(`/api/suggestions?status=pending&limit=30&cursor=${encodeURIComponent(cursor)}`);
      setRows((current) => [...(current ?? []), ...page.suggestions]);
      setCursor(page.next_cursor);
    } catch {
      setProblem("Earlier suggestions couldn't be loaded. Check your connection.");
    } finally {
      setLoadingMore(false);
    }
  }

  // A decision keeps its place on the screen, showing what happened and an undo,
  // until you leave. Undoing an earlier decision brings it back to the top.
  function changed(next: Suggestion) {
    setRows((current) => {
      const list = current ?? [];
      return list.some((row) => row.id === next.id) ? list.map((row) => (row.id === next.id ? next : row)) : next.status === "pending" ? [next, ...list] : list;
    });
    setDecided((current) => (current && next.status === "pending" ? current.filter((row) => row.id !== next.id) : (current?.map((row) => (row.id === next.id ? next : row)) ?? null)));
  }

  const waiting = rows?.filter((row) => row.status === "pending").length ?? 0;

  return (
    <Screen>
      {!wide && <LinkText variant="small" soft label="Back to today" onPress={() => router.navigate("/today")} style={{ alignSelf: "flex-start", marginBottom: 24 }} />}
      <ScreenTitle>Inbox</ScreenTitle>
      <T soft>What your entries suggested. Nothing becomes a task, a reminder, a track or part of your schedule until you accept it.</T>

      {problem && (
        <Notice style={{ marginTop: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}

      {rows && rows.length === 0 && (
        <T testID="inbox-empty" style={{ marginTop: 28 }}>
          Nothing is waiting for you.
        </T>
      )}

      {rows?.map((suggestion, index) => (
        <View key={suggestion.id} style={{ paddingVertical: 24, marginTop: index === 0 ? 8 : 0, borderTopWidth: index === 0 ? 0 : 1, borderColor: colors.line }}>
          <SuggestionBlock suggestion={suggestion} onChange={changed} />
        </View>
      ))}

      {rows && rows.length > 0 && waiting === 0 && (
        <T soft style={{ paddingBottom: 24 }}>
          That's everything.
        </T>
      )}

      {cursor && <Button quiet label="Show earlier suggestions" disabled={loadingMore} onPress={() => void more()} style={{ marginBottom: 24 }} />}

      {rows && (
        <View style={{ marginTop: rows.length === 0 ? 28 : 0 }}>
          <Disclosure
            title="Decisions you've made"
            onOpen={() => {
              opened.current = true;
              void loadDecided();
            }}
          >
            {decidedProblem && (
              <T variant="small" soft accessibilityRole="alert" style={{ marginTop: 12 }}>
                {decidedProblem}
              </T>
            )}
            {decided?.length === 0 && (
              <T variant="small" soft style={{ marginTop: 12 }}>
                None yet.
              </T>
            )}
            {decided?.map((suggestion) => (
              <View key={suggestion.id} style={{ paddingVertical: 16, marginTop: 12, borderTopWidth: 1, borderStyle: "dashed", borderColor: colors.line }}>
                <SuggestionBlock suggestion={suggestion} onChange={changed} />
              </View>
            ))}
          </Disclosure>
        </View>
      )}
    </Screen>
  );
}
