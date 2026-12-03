import { useId, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Circle, Defs, Line, Pattern, Rect } from "react-native-svg";
import { useTheme } from "../theme";

/** Where the margin rule of a "margin" page sits, and how far its text is indented past it. */
export const MARGIN_RULE = 22;
export const MARGIN_INDENT = MARGIN_RULE + 14;

interface Props {
  children: ReactNode;
  /** The line height of the reading text on this page: one rule per line. */
  lineHeight: number;
  /** Space above the first line of text (a text box's padding). */
  top?: number;
  /** How far the text inside has scrolled, so the rules move with it. */
  scrolled?: number;
  /** Where the margin rule goes, from the left edge. */
  ruleX?: number;
  /** False when the text inside indents itself past the margin rule (a text box's own padding). */
  indent?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * The look's paper behind reading text: plain, ruled (one rule under each
 * line of text), a dot grid, or ruled with a margin rule on the left and the
 * text indented past it. The rules follow the text's line height, so they line
 * up with it; they are drawn in the look's quiet line colour.
 */
export function Paper({ children, lineHeight, top = 0, scrolled = 0, ruleX = MARGIN_RULE, indent = true, style }: Props) {
  const { paper, colors } = useTheme();
  const id = `paper${useId().replace(/[^A-Za-z0-9]/g, "")}`;
  // Each rule sits on the bottom of its line box, just under the descenders.
  const offset = (((top - scrolled) % lineHeight) + lineHeight) % lineHeight;
  const dot = lineHeight / 2;
  // The same wrapper whatever the paper, so switching looks never rebuilds the text inside (a focused box keeps its focus).
  return (
    <View style={[style, paper === "margin" && indent && { paddingLeft: MARGIN_INDENT }]}>
      {paper !== "plain" && (
        <View pointerEvents="none" style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Svg width="100%" height="100%">
            <Defs>
              {paper === "dots" ? (
                <Pattern id={id} patternUnits="userSpaceOnUse" x={0} y={offset} width={dot} height={dot}>
                  <Circle cx={dot / 2} cy={dot - 1} r={1.15} fill={colors.line} />
                </Pattern>
              ) : (
                <Pattern id={id} patternUnits="userSpaceOnUse" x={0} y={offset} width={8} height={lineHeight}>
                  <Line x1={0} y1={lineHeight - 0.5} x2={8} y2={lineHeight - 0.5} stroke={colors.line} strokeWidth={1} />
                </Pattern>
            )}
          </Defs>
          <Rect x={0} y={0} width="100%" height="100%" fill={`url(#${id})`} />
          {paper === "margin" && <Line x1={ruleX} y1={0} x2={ruleX} y2="100%" stroke={colors.line} strokeWidth={1.5} />}
        </Svg>
      </View>
      )}
      {children}
    </View>
  );
}
