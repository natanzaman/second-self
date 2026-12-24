import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Platform, Pressable, type GestureResponderEvent, type PressableProps } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { shade } from "../looks";
import { useTheme } from "../theme";
import { useReducedMotion } from "./InkTrace";
import { KEY_PRESS_SCALE, keyMotionFor, POP_FROM, popSpring, RING_MS } from "./keyMotion";
import { usePressScale } from "./Motion";
import { PRESS_SCALE } from "./motionValues";

interface KeyProps extends Pick<PressableProps, "onPressIn" | "onPressOut" | "onPress" | "disabled" | "testID"> {
  label: string;
  /** The record key shows a red dot that becomes a square while recording. */
  recording?: boolean;
  /** An ink key carries a glyph instead of the dot. */
  glyph?: ReactNode;
}

const SIZE = 96;
const noop = () => undefined;

/** The ring that breathes behind the key while it records. It takes no touches and no room. */
function RecordRing({ color, reduced }: { color: string; reduced: boolean }) {
  const progress = useRef(new Animated.Value(0)).current;
  const { moves, ring } = keyMotionFor(reduced);

  useEffect(() => {
    if (!moves) return;
    // In the browser a loop on the "native" driver plays once and stops, so the ring is driven from JavaScript there.
    const breath = Animated.loop(
      Animated.timing(progress, { toValue: 1, duration: RING_MS, easing: Easing.out(Easing.quad), useNativeDriver: Platform.OS !== "web", isInteraction: false }),
    );
    breath.start();
    return () => {
      breath.stop();
      progress.setValue(0);
    };
  }, [moves, progress]);

  const between = (from: number, to: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
  return (
    <Animated.View
      testID="key-ring"
      style={{
        pointerEvents: "none",
        position: "absolute",
        top: 0,
        left: 0,
        width: SIZE,
        height: SIZE,
        borderRadius: SIZE / 2,
        backgroundColor: color,
        opacity: between(ring.from.opacity, ring.to.opacity),
        transform: [{ scale: between(ring.from.scale, ring.to.scale) }],
      }}
    />
  );
}

/** The dot's scale: it pops each time recording starts or stops, and is still on first mount. */
function usePop(recording: boolean, reduced: boolean) {
  const scale = useRef(new Animated.Value(1)).current;
  const was = useRef(recording);

  // Before paint, so the new shape is never seen at full size first.
  useLayoutEffect(() => {
    const flipped = was.current !== recording;
    was.current = recording;
    if (!flipped || !keyMotionFor(reduced).moves) {
      scale.setValue(1);
      return;
    }
    scale.setValue(POP_FROM);
    Animated.spring(scale, { ...popSpring, toValue: 1, useNativeDriver: true }).start();
  }, [recording, reduced, scale]);

  return scale;
}

/**
 * The one button. The look decides how it is drawn: plain (a raised disc of
 * paper), "glow" (a soft halo in the recording colour while recording) or
 * "raised" (a hardware key: the record key filled with the recording colour,
 * a darker lower edge, and its dot in paper).
 */
export function Key({ label, recording, glyph, disabled, ...press }: KeyProps) {
  const { colors, key } = useTheme();
  const ink = glyph !== undefined;
  const raised = key === "raised";
  const fill = ink ? colors.ink : raised ? colors.record : colors.paperRaised;
  const dot = recording ? SIZE * 0.36 : SIZE * 0.62;
  const glow = key === "glow" && recording;
  const reduced = useReducedMotion();
  const pop = usePop(!!recording, reduced);
  const give = usePressScale();
  const giveScale = give.scale.interpolate({ inputRange: [PRESS_SCALE, 1], outputRange: [KEY_PRESS_SCALE, 1] });
  const [pressed, setPressed] = useState(false);

  // The caller's handler goes first: hold-to-talk starts and stops on it.
  const pressIn = (event: GestureResponderEvent) => {
    press.onPressIn?.(event);
    setPressed(true);
    give.onPressIn();
  };
  const pressOut = (event: GestureResponderEvent) => {
    press.onPressOut?.(event);
    setPressed(false);
    give.onPressOut();
  };

  return (
    // The wrapper is exactly the key's size, so the ring inside it moves nothing on the screen.
    <Animated.View style={{ width: SIZE, height: SIZE, transform: [{ scale: giveScale }] }}>
      {recording && !disabled && <RecordRing color={colors.record} reduced={reduced} />}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: !!disabled }}
        disabled={disabled}
        // Press-in must arrive the instant the key goes down, however brief the
        // tap: hold-to-talk depends on it. Without these two, a very quick tap in
        // the browser is dropped before it registers.
        unstable_pressDelay={0}
        {...(Platform.OS === "web" ? ({ delayPressIn: 0 } as object) : null)}
        {...press}
        onPress={press.onPress ?? noop}
        onPressIn={pressIn}
        onPressOut={pressOut}
        style={[
          {
            width: SIZE,
            height: SIZE,
            borderRadius: SIZE / 2,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: fill,
            borderWidth: ink || raised ? 0 : 1.5,
            borderColor: colors.line,
            opacity: disabled ? 0.4 : 1,
            shadowColor: colors.keyShadow,
            shadowOpacity: 1,
            shadowRadius: 12,
            shadowOffset: { width: 0, height: 9 },
            elevation: 6,
          },
          raised && { borderBottomWidth: pressed ? 3 : 6, borderBottomColor: shade(fill, 0.32) },
          glow && { shadowColor: colors.record, shadowOpacity: 0.85, shadowRadius: 28, shadowOffset: { width: 0, height: 0 } },
          // Holding the key must not select text or open a menu in the browser.
          Platform.OS === "web" && ({ userSelect: "none", touchAction: "none" } as object),
        ]}
      >
        {ink ? glyph : <Animated.View testID={recording ? "key-square" : "key-dot"} style={{ width: dot, height: dot, borderRadius: recording ? dot * 0.18 : dot / 2, backgroundColor: raised ? colors.paperRaised : colors.record, transform: [{ scale: pop }] }} />}
      </Pressable>
    </Animated.View>
  );
}

const glyphProps = { width: 34, height: 34, viewBox: "0 0 24 24", fill: "none" as const };
const stroke = { strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

export function CheckGlyph({ color }: { color: string }) {
  return (
    <Svg {...glyphProps}>
      <Path d="M5 12.5l4.5 4.5L19 7.5" stroke={color} {...stroke} />
    </Svg>
  );
}

export function CameraGlyph({ color }: { color: string }) {
  return (
    <Svg {...glyphProps}>
      <Path d="M4 8.5h3l1.5-2.5h7L17 8.5h3v10H4z" stroke={color} {...stroke} />
      <Circle cx={12} cy={13.2} r={3.2} stroke={color} {...stroke} />
    </Svg>
  );
}

export function CloseGlyph({ color }: { color: string }) {
  return (
    <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
      <Path d="M6 6l12 12M18 6L6 18" stroke={color} {...stroke} />
    </Svg>
  );
}
