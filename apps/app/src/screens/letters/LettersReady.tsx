import type { LetterList } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, View } from "react-native";
import { api } from "../../lib/api";
import { dayAndMonth } from "../../lib/dates";
import { readyLine } from "../../lib/letters";
import { useForeground } from "../../lib/useForeground";
import { useTheme } from "../../theme";
import { T } from "../../ui/Text";
import { Envelope } from "./Envelope";

/** On Today: the letters that can be opened now, a line each. Nothing at all when there are none, or they cannot be read. */
export function LettersReady() {
  const router = useRouter();
  const { colors } = useTheme();
  const [data, setData] = useState<LetterList | null>(null);

  const load = useCallback(() => {
    let alive = true;
    api<LetterList>("/api/letters")
      .then((next) => alive && setData(next))
      .catch(() => alive && setData(null));
    return () => {
      alive = false;
    };
  }, []);
  useFocusEffect(load);
  // Back from the background (or a hidden browser tab): today may be another day.
  useForeground(load);

  if (!data?.ready.length) return null;

  return (
    <View testID="letters-ready" style={{ marginTop: 28, paddingTop: 24, borderTopWidth: 1, borderColor: colors.line, gap: 14 }}>
      {data.ready.map((letter) => (
        <Pressable
          key={letter.id}
          accessibilityRole="link"
          testID="letter-ready"
          onPress={() => router.navigate(`/letters/${letter.id}`)}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 14, minHeight: 44, opacity: pressed ? 0.7 : 1 })}
        >
          <Envelope width={44} />
          <T weight="medium" style={{ flex: 1 }}>
            {readyLine(dayAndMonth(letter.sealed_on))}
          </T>
        </Pressable>
      ))}
    </View>
  );
}
