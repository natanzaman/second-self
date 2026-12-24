import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, type StyleProp, type ViewStyle } from "react-native";
import { useReducedMotion } from "./InkTrace";
import { POP_PEAK, POP_RISE, popSpring, shouldPop, type PopSignal } from "./popValues";

/**
 * Gives a small mark (a tick, a dot, a number) a quick pop each time `signal`
 * changes. Still on first mount and with reduced motion. Only its transform
 * changes, so nothing around it is laid out again.
 */
export function Pop({ children, signal, style }: { children: ReactNode; signal: PopSignal; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const shown = useRef(signal);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    const pop = shouldPop(shown.current, signal, mounted.current);
    shown.current = signal;
    mounted.current = true;
    if (!pop || reduced) {
      scale.setValue(1);
      return;
    }
    // Changed again mid-pop, it carries on from the size it has.
    const animation = Animated.sequence([
      Animated.timing(scale, { toValue: POP_PEAK, duration: POP_RISE, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.spring(scale, { ...popSpring, toValue: 1, useNativeDriver: true }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [signal, reduced, scale]);

  return <Animated.View style={[style, { transform: [{ scale }] }]}>{children}</Animated.View>;
}
