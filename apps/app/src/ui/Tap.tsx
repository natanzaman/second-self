import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Pressable, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import { useReducedMotion } from "./InkTrace";
import { pressSpring } from "./motionValues";
import { resolveTapStyle, TAP_DIM, TAP_SINK, tapScale, tapStyle } from "./tapValues";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

interface TapProps extends Omit<PressableProps, "style"> {
  /** Plain, or a function of `pressed` (only that: hover is not passed on). */
  style?: StyleProp<ViewStyle> | ((state: { pressed: boolean }) => StyleProp<ViewStyle>);
  /** Opacity while pressed. */
  dim?: number;
  /** Scale while pressed. */
  sink?: number;
}

/**
 * A Pressable for rows, cards and swatches that gives a little under a finger.
 * One element, not a wrapper, so it lays out as a Pressable does. It owns
 * `transform`: one passed in `style` is replaced.
 */
export function Tap({ dim = TAP_DIM, sink = TAP_SINK, style, disabled, onPressIn, onPressOut, ...rest }: TapProps) {
  const reduced = useReducedMotion();
  // An animated component cannot take its style as a function of `pressed`, so that is kept here.
  const [pressed, setPressed] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;

  const press = useCallback(
    (down: boolean) => {
      setPressed(down);
      const toValue = tapScale(down, reduced, sink);
      if (reduced) scale.setValue(toValue);
      else Animated.spring(scale, { ...pressSpring, toValue, useNativeDriver: true }).start();
    },
    [reduced, scale, sink],
  );

  // A row switched off under the finger may never hear the finger lift.
  useEffect(() => {
    if (disabled) press(false);
  }, [disabled, press]);

  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      onPressIn={(event) => {
        press(true);
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        press(false);
        onPressOut?.(event);
      }}
      style={[resolveTapStyle<StyleProp<ViewStyle>>(style, pressed), tapStyle(pressed, dim), { transform: [{ scale }] }]}
    />
  );
}
