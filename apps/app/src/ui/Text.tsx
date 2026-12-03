import { Text as NativeText, type StyleProp, type TextProps, type TextStyle } from "react-native";
import { readingType, size, useTheme, type FontWeight } from "../theme";

type Variant = "body" | "small" | "lead" | "reading" | "readingSmall";

const VARIANTS: Record<Exclude<Variant, "reading" | "readingSmall">, TextStyle> = {
  body: { fontSize: size.body, lineHeight: Math.round(size.body * 1.45) },
  small: { fontSize: size.small, lineHeight: Math.round(size.small * 1.45) },
  lead: { fontSize: size.lead, lineHeight: Math.round(size.lead * 1.3) },
};

export interface TProps extends TextProps {
  variant?: Variant;
  weight?: FontWeight;
  /** Secondary text. */
  soft?: boolean;
  color?: string;
  style?: StyleProp<TextStyle>;
}

/**
 * All text goes through here so the look's typefaces, the type scale and tabular
 * numerals stay consistent. Weight picks a font file rather than `fontWeight`,
 * because each weight is its own bundled font.
 */
export function T({ variant = "body", weight, soft, color, style, ...rest }: TProps) {
  const theme = useTheme();
  const { colors } = theme;
  const reading = variant === "reading" || variant === "readingSmall";
  return (
    <NativeText
      {...rest}
      style={[
        { color: color ?? (soft ? colors.inkSoft : colors.ink), fontVariant: ["tabular-nums"] },
        reading ? readingType(theme, variant) : [VARIANTS[variant], { fontFamily: theme.fonts[weight ?? "regular"] }],
        style,
      ]}
    />
  );
}

/** A highlighter mark: a search hit, or a word the machine was unsure of. */
export function Mark({ children, ...rest }: TextProps) {
  const { colors } = useTheme();
  return (
    <NativeText {...rest} style={{ backgroundColor: colors.marker, color: colors.markerInk }}>
      {children}
    </NativeText>
  );
}
