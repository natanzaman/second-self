import { useEffect, useRef } from "react";
import { Animated, View } from "react-native";
import { useTheme } from "../theme";
import { useReducedMotion } from "../ui/InkTrace";
import { T } from "../ui/Text";

/** "Transcribing" with a small pulsing dot: something is still being read. */
export function Working({ text, small }: { text: string; small?: boolean }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const opacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (reduced) return;
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.2, duration: 600, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 600, useNativeDriver: true }),
      ]),
    );
    pulse.start();
    return () => pulse.stop();
  }, [opacity, reduced]);

  return (
    <View testID="working" accessibilityRole="progressbar" accessibilityLabel={text} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <T variant={small ? "small" : "body"} soft>
        {text}
      </T>
      <Animated.View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.inkSoft, opacity }} />
    </View>
  );
}
