import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, View } from "react-native";
import Svg, { Circle, Line, Polyline } from "react-native-svg";
import { useTheme } from "../theme";
import { getReduced, setReduced, subscribe } from "./reducedMotionStore";

// The line across the capture screen. At rest it is a still baseline with the
// pen waiting at its end. While you talk, the pen writes your voice across the
// page: one continuous ink line, the way a journal page fills.

interface Props {
  /** Returns the current loudness, 0..1. Absent when nothing is being recorded. */
  level?: () => number;
}

const HEIGHT = 136;
const STEP = 3; // points between samples
const PEN_INSET = 28;

// One listener for the whole app, never removed: on the web, react-native-web tells
// listeners apart by their source text, so removing one can remove another's.
void AccessibilityInfo.isReduceMotionEnabled().then(setReduced, () => undefined);
AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, getReduced, getReduced);
}

export function InkTrace({ level }: Props) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const [samples, setSamples] = useState<number[]>([]);
  const state = useRef({ samples: [] as number[], smooth: 0, frame: 0 });

  useEffect(() => {
    state.current = { samples: [], smooth: 0, frame: 0 };
    setSamples([]);
    if (!level || width === 0) return;

    const capacity = Math.ceil((width - PEN_INSET) / STEP) + 1;
    let raf = 0;
    const tick = () => {
      const s = state.current;
      s.frame += 1;
      s.smooth += (level() - s.smooth) * 0.35;
      // With reduced motion the line advances a few times a second instead of every other frame.
      if (s.frame % (reduced ? 12 : 2) === 0) {
        // Alternate above and below the baseline so loudness reads as handwriting-like strokes.
        const sign = s.samples.length % 2 === 0 ? 1 : -1;
        s.samples.push(sign * s.smooth * (0.55 + Math.random() * 0.45));
        if (s.samples.length > capacity) s.samples = s.samples.slice(-capacity);
        setSamples(s.samples.slice());
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [level, width, reduced]);

  const mid = HEIGHT / 2;
  const penX = Math.max(0, width - PEN_INSET);
  const start = penX - (samples.length - 1) * STEP;
  const points = samples.map((sample, index) => `${(start + index * STEP).toFixed(1)},${(mid - sample * HEIGHT * 0.42).toFixed(1)}`).join(" ");
  const penY = mid - (samples.at(-1) ?? 0) * HEIGHT * 0.42;

  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ height: HEIGHT, width: "100%" }}>
      {width > 0 && (
        <Svg width={width} height={HEIGHT}>
          {/* Baseline: where ink has not reached yet. */}
          <Line x1={0} y1={mid} x2={width} y2={mid} stroke={colors.line} strokeWidth={1.5} />
          {samples.length > 1 && <Polyline points={points} fill="none" stroke={colors.trace} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />}
          {/* The pen. */}
          <Circle cx={penX} cy={penY} r={level ? 5 : 4} fill={level ? colors.record : colors.ink} />
        </Svg>
      )}
    </View>
  );
}
