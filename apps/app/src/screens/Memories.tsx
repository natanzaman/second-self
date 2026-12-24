import type { CoreMemory, CoreMemoryList, MemoryKind } from "@second-self/shared";
import { MEMORY_KIND_NAMES, MEMORY_KINDS } from "@second-self/shared/values";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, View } from "react-native";
import { api, OfflineError } from "../lib/api";
import { dayText } from "../lib/when";
import { useTheme } from "../theme";
import { Choices, LinkText, Notice } from "../ui/controls";
import { Screen, ScreenTitle } from "../ui/Shell";
import { T } from "../ui/Text";

type Filter = MemoryKind | "all";

/** "2 passages, last yesterday." */
export function supportText(memory: Pick<CoreMemory, "evidence_count" | "last_seen_on">): string {
  const passages = memory.evidence_count === 1 ? "1 passage" : `${memory.evidence_count} passages`;
  if (!memory.last_seen_on) return `${passages}.`;
  const day = dayText(memory.last_seen_on);
  return `${passages}, last ${/^(Today|Yesterday|Tomorrow)$/.test(day) ? day.toLowerCase() : `on ${day}`}.`;
}

/**
 * The core memories you have kept: the sentences you marked, each standing on
 * the passages it came from, most recently supported first. Archived ones are
 * kept too, out of the way at the bottom.
 */
export function Memories() {
  const router = useRouter();
  const { colors } = useTheme();
  const [filter, setFilter] = useState<Filter>("all");
  const [list, setList] = useState<CoreMemoryList | null>(null);
  const [kinds, setKinds] = useState<MemoryKind[]>([]);
  const [archived, setArchived] = useState<CoreMemory[] | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async (which: Filter) => {
    try {
      const next = await api<CoreMemoryList>(`/api/memories${which === "all" ? "" : `?kind=${which}`}`);
      setList(next);
      // The filter offers the kinds you have used.
      if (which === "all") setKinds(MEMORY_KINDS.filter((kind) => next.memories.some((memory) => memory.kind === kind)));
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof OfflineError ? "No connection. Your core memories will load when you're back online." : "Your core memories couldn't be loaded.");
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load(filter);
      setArchived(null);
      setShowArchived(false);
    }, [load, filter]),
  );

  async function openArchived() {
    try {
      setArchived((await api<CoreMemoryList>("/api/memories?archived=1")).memories);
      setShowArchived(true);
      setProblem(null);
    } catch (error) {
      // One line, as for the list itself; the way to them stays where it was.
      setProblem(error instanceof OfflineError ? "No connection. Archived core memories will load when you're back online." : "Archived core memories couldn't be loaded.");
    }
  }

  const memories = list?.memories ?? [];

  return (
    <Screen>
      <ScreenTitle>Core memories</ScreenTitle>
      <T soft>What you chose to remember, each with the passages it stands on.</T>

      {kinds.length > 1 && (
        <View style={{ marginLeft: -10, marginTop: 14 }}>
          <Choices small label="Which kind" options={[{ value: "all" as Filter, label: "All" }, ...kinds.map((kind) => ({ value: kind as Filter, label: MEMORY_KIND_NAMES[kind] }))]} value={filter} onChange={setFilter} />
        </View>
      )}

      {problem && (
        <Notice style={{ marginTop: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}

      {list && memories.length === 0 && (
        <T soft testID="memories-empty" style={{ marginTop: 24 }}>
          {filter === "all" ? "Nothing kept yet. On any entry, Remember this keeps a passage here." : `No ${MEMORY_KIND_NAMES[filter].toLowerCase()} kept.`}
        </T>
      )}

      <View style={{ marginTop: 8 }}>
        {memories.map((memory, index) => (
          <MemoryRow key={memory.id} memory={memory} first={index === 0} onOpen={() => router.navigate(`/memories/${memory.id}`)} />
        ))}
      </View>

      {list && list.archived_count > 0 && (
        <View style={{ marginTop: 28, paddingTop: 16, borderTopWidth: 1, borderColor: colors.line }}>
          {showArchived ? (
            <>
              <T variant="small" weight="semibold">
                Archived
              </T>
              <T variant="small" soft style={{ marginTop: 2 }}>
                Kept, with every passage, and can be brought back from their page.
              </T>
              {archived?.map((memory, index) => (
                <MemoryRow key={memory.id} memory={memory} first={index === 0} onOpen={() => router.navigate(`/memories/${memory.id}`)} />
              ))}
            </>
          ) : (
            <LinkText variant="small" soft label={list.archived_count === 1 ? "One archived" : `${list.archived_count} archived`} testID="show-archived" onPress={() => void openArchived()} style={{ alignSelf: "flex-start" }} />
          )}
        </View>
      )}
    </Screen>
  );
}


function MemoryRow({ memory, first, onOpen }: { memory: CoreMemory; first: boolean; onOpen(): void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="link"
      testID="memory-row"
      onPress={onOpen}
      style={({ pressed }) => ({ paddingVertical: 16, borderTopWidth: first ? 0 : 1, borderColor: colors.line, opacity: pressed ? 0.7 : 1 })}
    >
      <T variant="lead" weight="medium" testID="memory-statement">
        {memory.statement}
      </T>
      <T variant="small" soft testID="memory-meta" style={{ marginTop: 2 }}>
        {MEMORY_KIND_NAMES[memory.kind]}, {memory.level_name}. {supportText(memory)}
      </T>
    </Pressable>
  );
}
