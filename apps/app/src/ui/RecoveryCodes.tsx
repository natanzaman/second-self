import { View } from "react-native";
import { useTheme } from "../theme";
import { T } from "./Text";

/** Recovery codes in two columns, selectable, as they are shown the one time they exist in plain. */
export function RecoveryCodes({ codes }: { codes: string[] }) {
  const { colors, radius } = useTheme();
  return (
    <View
      accessibilityRole="list"
      testID="recovery-codes"
      style={{ flexDirection: "row", flexWrap: "wrap", padding: 16, rowGap: 6, borderRadius: Math.min(radius.card, 18), backgroundColor: colors.paperRaised, borderWidth: 1.5, borderColor: colors.line }}
    >
      {codes.map((code) => (
        <T key={code} selectable weight="semibold" style={{ width: "50%", letterSpacing: 0.6 }}>
          {code}
        </T>
      ))}
    </View>
  );
}
