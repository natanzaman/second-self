import type { OnThisDay } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, View } from "react-native";
import { api } from "../../lib/api";
import { dayAndMonth } from "../../lib/dates";
import { inOrder } from "../../lib/inOrder";
import { spanText } from "../../lib/lookBack";
import { useForeground } from "../../lib/useForeground";
import { useTheme } from "../../theme";
import { LinkText } from "../../ui/controls";
import { useGo } from "../../ui/Shell";
import { T } from "../../ui/Text";

/** The furthest-back memory of this day, at the foot of Today. Nothing shows when there is none, or it was never read. */
export function OnThisDayBlock() {
  const go = useGo();
  const router = useRouter();
  const { colors } = useTheme();
  const [data, setData] = useState<OnThisDay | null>(null);

  const [settle] = useState(inOrder);

  // A failed refresh leaves the memory that is already there.
  const load = useCallback(() => void settle(api<OnThisDay>("/api/look-back/today"), setData), [settle]);
  useFocusEffect(load);
  // Back from the background (or a hidden browser tab): today may be another day.
  useForeground(load);

  const memory = data?.memories[0];
  const entry = memory?.entries[0];
  if (!memory || !entry) return null;

  return (
    <View testID="on-this-day" style={{ marginTop: 28, paddingTop: 24, borderTopWidth: 1, borderColor: colors.line, gap: 8 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 16 }}>
        <T accessibilityRole="header" variant="lead" weight="bold" style={{ flex: 1 }}>
          {spanText(memory.span)}
        </T>
        <LinkText variant="small" soft label="Look back" onPress={() => go("/look-back")} />
      </View>
      <Pressable accessibilityRole="link" onPress={() => router.navigate(`/entries/${entry.id}`)} style={({ pressed }) => ({ gap: 4, opacity: pressed ? 0.7 : 1 })}>
        <T variant="small" soft>
          {dayAndMonth(memory.date)}
        </T>
        <T variant="readingSmall" soft={!entry.preview} numberOfLines={2}>
          {entry.preview || "No words yet."}
        </T>
      </Pressable>
    </View>
  );
}
