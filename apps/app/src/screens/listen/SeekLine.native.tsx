import { useState } from "react";
import { View, type GestureResponderEvent } from "react-native";
import { duration } from "../../lib/dates";
import { useTheme } from "../../theme";
import type { SeekLineProps } from "./SeekLine.types";

const STEP_MS = 5000;

/** Where it is in the recording: press or drag along it. The jump is made when the finger lifts. */
export function SeekLine({ at, length, onSeek }: SeekLineProps) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const [held, setHeld] = useState<number | null>(null);
  const shown = held ?? at;
  const fraction = length ? Math.min(1, shown / length) : 0;
  const place = (event: GestureResponderEvent) => (length && width > 0 ? Math.max(0, Math.min(1, event.nativeEvent.locationX / width)) * length : null);

  return (
    <View
      testID="listen-seek"
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Position in the recording"
      accessibilityValue={{ text: `${duration(shown)} of ${duration(length ?? 0)}` }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => length && onSeek(at + (event.nativeEvent.actionName === "increment" ? STEP_MS : -STEP_MS))}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => length !== null}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event) => setHeld(place(event))}
      onResponderMove={(event) => setHeld(place(event))}
      onResponderTerminate={() => setHeld(null)}
      onResponderRelease={(event) => {
        const to = place(event);
        setHeld(null);
        if (to !== null) onSeek(to);
      }}
      style={{ height: 44, justifyContent: "center" }}
    >
      {/* Nothing inside takes the touch, or where it landed would be counted from there. */}
      <View pointerEvents="none" style={{ height: 4, borderRadius: 2, backgroundColor: colors.line }}>
        <View style={{ width: `${fraction * 100}%`, height: 4, borderRadius: 2, backgroundColor: colors.ink }} />
        <View style={{ position: "absolute", top: -6, left: `${fraction * 100}%`, marginLeft: -8, width: 16, height: 16, borderRadius: 8, backgroundColor: colors.ink }} />
      </View>
    </View>
  );
}
