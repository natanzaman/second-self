import type { DecisionList } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { View } from "react-native";
import { api } from "../../lib/api";
import { useForeground } from "../../lib/useForeground";
import { useTheme } from "../../theme";
import { LinkText } from "../../ui/controls";

/** On Today: a line for each decision whose day to look again has come. Nothing at all when there is none, or they cannot be read. */
export function DecisionsDue() {
  const router = useRouter();
  const { colors } = useTheme();
  const [list, setList] = useState<DecisionList | null>(null);

  const load = useCallback(() => {
    let alive = true;
    api<DecisionList>("/api/decisions")
      .then((next) => alive && setList(next))
      .catch(() => alive && setList(null));
    return () => {
      alive = false;
    };
  }, []);
  useFocusEffect(load);
  // Back from the background (or a hidden browser tab): today may be another day.
  useForeground(load);

  if (!list || list.due.length === 0) return null;
  return (
    <View testID="decisions-due" style={{ marginTop: 28, paddingTop: 24, borderTopWidth: 1, borderColor: colors.line, gap: 10 }}>
      {list.due.map((decision) => (
        <LinkText key={decision.id} label={`You wanted to look at this again: ${decision.title}`} onPress={() => router.push(`/decisions/${decision.id}`)} style={{ alignSelf: "flex-start" }} />
      ))}
    </View>
  );
}
