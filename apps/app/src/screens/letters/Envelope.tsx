import { Animated, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import { useTheme } from "../../theme";

/** A closed envelope with a wax seal, or an opened one without. `seal` fades and lifts the seal as it is broken (1 whole, 0 gone). */
export function Envelope({ width, opened, seal }: { width: number; opened?: boolean; seal?: Animated.Value }) {
  const { colors } = useTheme();
  const height = Math.round(width * 0.68);
  const wax = Math.round(width * 0.2);
  // Drawn at 100 by 68; lines keep the same weight at any size.
  const line = 150 / width;
  return (
    <View style={{ width, height }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <Svg width={width} height={height} viewBox="0 0 100 68">
        <Rect x={line} y={line} width={100 - 2 * line} height={68 - 2 * line} rx={4} fill={colors.paperRaised} stroke={colors.inkSoft} strokeWidth={line} />
        <Path d={opened ? "M3 65 L50 32 L97 65" : "M3 3 L50 38 L97 3"} fill="none" stroke={colors.inkSoft} strokeWidth={line} strokeLinejoin="round" />
      </Svg>
      {!opened && (
        <Animated.View
          style={{
            position: "absolute",
            left: (width - wax) / 2,
            top: height * 0.56 - wax / 2,
            width: wax,
            height: wax,
            borderRadius: wax / 2,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.accent,
            opacity: seal ?? 1,
            transform: seal ? [{ scale: seal.interpolate({ inputRange: [0, 1], outputRange: [1.5, 1] }) }] : [],
          }}
        >
          <View style={{ width: wax * 0.62, height: wax * 0.62, borderRadius: wax, borderWidth: Math.max(1, wax / 24), borderColor: colors.onAccent, opacity: 0.6 }} />
        </Animated.View>
      )}
    </View>
  );
}
