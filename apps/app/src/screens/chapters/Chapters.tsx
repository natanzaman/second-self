import type { Chapter, ChapterList } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { api, OfflineError } from "../../lib/api";
import { useForeground } from "../../lib/useForeground";
import { Button, LinkText, Notice } from "../../ui/controls";
import { Screen, ScreenTitle, useGo } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { ChapterText, LifeLine } from "./LifeLine";

/** The chapters of a life down one line, the latest at the top. */
export function Chapters() {
  const router = useRouter();
  const go = useGo();
  const [list, setList] = useState<ChapterList | null>(null);
  const [archived, setArchived] = useState<Chapter[] | null>(null);
  const [showing, setShowing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Which answer still counts, when the list is asked for twice in a row.
  const ticket = useRef(0);

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    try {
      const [next, away] = await Promise.all([api<ChapterList>("/api/chapters"), showing ? api<ChapterList>("/api/chapters?archived=1") : null]);
      if (mine !== ticket.current) return;
      setList(next);
      if (away) setArchived(away.chapters);
      setProblem(null);
    } catch (error) {
      if (mine === ticket.current) setProblem(error instanceof OfflineError ? "No connection. Your chapters will load when you're back online." : "Your chapters couldn't be loaded.");
    }
  }, [showing]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  useForeground(() => void load());

  const open = (chapter: Chapter) => router.push(`/chapters/${chapter.id}`);

  return (
    <Screen>
      <LinkText variant="small" soft label="Back to look back" onPress={() => go("/look-back")} style={{ alignSelf: "flex-start", marginBottom: 24 }} />
      <ScreenTitle>Chapters</ScreenTitle>
      {problem && (
        <Notice style={{ marginTop: 6, marginBottom: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}
      {list && (
        <>
          <T soft>{list.chapters.length === 0 ? "A chapter is a stretch of your life with a name. Give it its days, and the entries inside them gather there." : "Stretches of your life, latest first."}</T>
          <Button quiet testID="new-chapter" label="New chapter" onPress={() => router.push("/chapters/new")} style={{ marginTop: 16, marginBottom: 20 }} />
          <LifeLine chapters={list.chapters} today={list.today} onOpen={open} />

          {list.archived_count > 0 && (
            <View style={{ marginTop: 28 }}>
              <LinkText variant="small" soft testID="archived-chapters" label={showing ? "Hide archived" : `Show archived (${list.archived_count})`} onPress={() => setShowing(!showing)} style={{ alignSelf: "flex-start" }} />
              {showing &&
                archived?.map((chapter) => (
                  <Pressable key={chapter.id} accessibilityRole="link" testID="archived-chapter-row" onPress={() => open(chapter)} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
                    <ChapterText chapter={chapter} today={list.today} />
                  </Pressable>
                ))}
            </View>
          )}
        </>
      )}
    </Screen>
  );
}
