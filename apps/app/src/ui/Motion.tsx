import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Easing, type StyleProp, type ViewStyle } from "react-native";
import { useReducedMotion } from "./InkTrace";
import { motionFor, pressSpring, slideSpring } from "./motionValues";

// The app's few movements. All of them change only transform and opacity, so
// nothing is laid out again while they run, and all of them hold still when the
// phone or browser asks for reduced motion.

// The hook only learns the setting after the first render, which is too late for
// something that moves as it appears. So the last known answer is kept here.
let knownReduced = false;
const learnReduced = (reduced: boolean) => void (knownReduced = reduced);
void AccessibilityInfo.isReduceMotionEnabled().then(learnReduced, () => undefined);
AccessibilityInfo.addEventListener("reduceMotionChanged", learnReduced);

function useMotion() {
  const live = useReducedMotion();
  const reduced = live || knownReduced;
  return { reduced, motion: motionFor(reduced) };
}

/** Lets a button give under a finger. Put `scale` in its transform. */
export function usePressScale(): { scale: Animated.Value; onPressIn(): void; onPressOut(): void } {
  const { reduced, motion } = useMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const to = motion.scale;
  const onPressIn = useCallback(() => {
    if (!reduced) Animated.spring(scale, { ...pressSpring, toValue: to, useNativeDriver: true }).start();
  }, [reduced, scale, to]);
  const onPressOut = useCallback(() => {
    if (reduced) scale.setValue(1);
    else Animated.spring(scale, { ...pressSpring, toValue: 1, useNativeDriver: true }).start();
  }, [reduced, scale]);
  return { scale, onPressIn, onPressOut };
}

interface EnterProps {
  children: ReactNode;
  /** Plays the entrance again each time this changes. The children stay mounted. */
  trigger?: string | number;
  style?: StyleProp<ViewStyle>;
}

/** Eases its children in: a short fade and a small rise. */
export function Enter({ children, trigger, style }: EnterProps) {
  const { reduced, motion } = useMotion();
  const progress = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  const settled = useRef(true);

  useLayoutEffect(() => {
    if (reduced) {
      settled.current = true;
      progress.setValue(1);
      return;
    }
    // Interrupted halfway, it carries on from where it is rather than blinking out.
    if (settled.current) progress.setValue(0);
    settled.current = false;
    const animation = Animated.timing(progress, { toValue: 1, duration: motion.enter, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    animation.start(({ finished }) => {
      if (finished) settled.current = true;
    });
    return () => animation.stop();
  }, [trigger, reduced, progress, motion.enter]);

  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [motion.rise, 0] });
  return <Animated.View style={[style, { opacity: progress, transform: [{ translateY }] }]}>{children}</Animated.View>;
}

/** Fades the app in when the look changes, so a new look does not snap into place. Still on first mount. */
export function LookFade({ children, lookId }: { children: ReactNode; lookId: string }) {
  const { reduced, motion } = useMotion();
  const opacity = useRef(new Animated.Value(1)).current;
  const shown = useRef(lookId);

  // Before the browser paints, so the new look is never seen at full strength first.
  useLayoutEffect(() => {
    const changed = shown.current !== lookId;
    shown.current = lookId;
    if (!changed || reduced) {
      opacity.setValue(1);
      return;
    }
    opacity.setValue(0);
    const animation = Animated.timing(opacity, { toValue: 1, duration: motion.look, easing: Easing.out(Easing.quad), useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [lookId, reduced, opacity, motion.look]);

  return <Animated.View style={{ flex: 1, opacity }}>{children}</Animated.View>;
}

/**
 * A mark that slides sideways to `x`. It appears in place, and when `span` (the
 * width it moves within) changes it jumps, so turning a phone does not send it gliding.
 */
export function Slide({ x, span, style }: { x: number; span: number; style?: StyleProp<ViewStyle> }) {
  const { reduced } = useMotion();
  const translateX = useRef(new Animated.Value(x)).current;
  const lastSpan = useRef(span);

  useLayoutEffect(() => {
    const resized = lastSpan.current !== span;
    lastSpan.current = span;
    if (reduced || resized) translateX.setValue(x);
    else Animated.spring(translateX, { ...slideSpring, toValue: x, useNativeDriver: true }).start();
  }, [x, span, reduced, translateX]);

  return <Animated.View style={[{ pointerEvents: "none", position: "absolute", left: 0 }, style, { transform: [{ translateX }] }]} />;
}
