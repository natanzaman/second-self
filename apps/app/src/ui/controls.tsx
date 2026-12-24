import { useEffect, useState, type ReactNode } from "react";
import {
  Animated,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type PressableProps,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { size, useTheme } from "../theme";
import { Enter, usePressScale } from "./Motion";
import { T, type TProps } from "./Text";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

interface ButtonProps extends Omit<PressableProps, "children" | "style"> {
  label: string;
  /** Outlined rather than filled. */
  quiet?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function Button({ label, quiet, disabled, style, onPressIn, onPressOut, ...rest }: ButtonProps) {
  const { colors, radius } = useTheme();
  // An animated component cannot take its style as a function of `pressed`, so that is kept here.
  const [pressed, setPressed] = useState(false);
  const { scale, onPressIn: shrink, onPressOut: release } = usePressScale();
  // A button switched off under the finger may never hear the finger lift.
  useEffect(() => {
    if (!disabled) return;
    setPressed(false);
    release();
  }, [disabled, release]);
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      {...rest}
      onPressIn={(event) => {
        setPressed(true);
        shrink();
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        setPressed(false);
        release();
        onPressOut?.(event);
      }}
      style={[
        {
          minHeight: 44,
          paddingHorizontal: 18,
          borderRadius: radius.button,
          alignItems: "center",
          justifyContent: "center",
          alignSelf: "flex-start",
          backgroundColor: quiet ? "transparent" : colors.accent,
          borderWidth: quiet ? 1.5 : 0,
          borderColor: colors.line,
          opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
        },
        style,
        { transform: [{ scale }] },
      ]}
    >
      <T weight="semibold" color={quiet ? colors.ink : colors.onAccent}>
        {label}
      </T>
    </AnimatedPressable>
  );
}

interface LinkProps extends Omit<TProps, "children"> {
  label: string;
  onPress(): void;
}

/** An underlined text action. Sits inline inside a sentence or on its own. */
export function LinkText({ label, onPress, variant, style, ...rest }: LinkProps) {
  const { colors } = useTheme();
  // A link inside a sentence keeps its plain size. The phone ignores padding there, but a browser would
  // stretch the link over the lines around it; the browser draws nested text as a span.
  const [inline, setInline] = useState(false);
  const watch = { ref: (node: { tagName?: string } | null) => void (node?.tagName === "SPAN" && setInline(true)) };
  // On its own: a target at least 44pt tall. The padding is taken back by the margins, so nothing moves.
  const tall = inline ? 0 : variant === "small" ? 13 : 11;
  const own = StyleSheet.flatten(style) ?? {};
  const room = (value: unknown) => (typeof value === "number" ? value : 0);
  return (
    <T
      {...watch}
      accessibilityRole="link"
      variant={variant}
      weight="medium"
      onPress={onPress}
      suppressHighlighting
      {...rest}
      style={[
        { textDecorationLine: "underline", textDecorationColor: colors.line },
        own,
        {
          paddingTop: room(own.paddingTop ?? own.paddingVertical ?? own.padding) + tall,
          paddingBottom: room(own.paddingBottom ?? own.paddingVertical ?? own.padding) + tall,
          marginTop: room(own.marginTop ?? own.marginVertical ?? own.margin) - tall,
          marginBottom: room(own.marginBottom ?? own.marginVertical ?? own.margin) - tall,
        },
      ]}
    >
      {label}
    </T>
  );
}

interface FieldProps extends TextInputProps {
  label: string;
  hint?: string;
  inputStyle?: StyleProp<TextStyle>;
}

export function Field({ label, hint, inputStyle, ...rest }: FieldProps) {
  const { colors, fonts, radius } = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <T variant="small" weight="semibold" nativeID={`${label}-label`}>
        {label}
      </T>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.inkSoft}
        {...rest}
        onFocus={(event) => (setFocused(true), rest.onFocus?.(event))}
        onBlur={(event) => (setFocused(false), rest.onBlur?.(event))}
        style={[
          {
            minHeight: 46,
            // Focus shows as a heavier border in ink, whatever the look's line colour; the padding gives back the extra width so nothing shifts.
            paddingVertical: focused ? 9 : 10,
            paddingHorizontal: focused ? 13 : 14,
            borderWidth: focused ? 2.5 : 1.5,
            borderColor: focused ? colors.ink : colors.line,
            borderRadius: Math.min(radius.card, 23),
            backgroundColor: colors.paperRaised,
            color: colors.ink,
            fontFamily: fonts.regular,
            fontSize: size.body,
          },
          inputStyle,
        ]}
      />
      {hint && (
        <T variant="small" soft>
          {hint}
        </T>
      )}
    </View>
  );
}

interface ChoicesProps<V extends string> {
  label: string;
  options: { value: V; label: string }[];
  value: V;
  /** The options decide what V is; a state setter passed here must not widen it. */
  onChange: (value: NoInfer<V>) => void;
  /** Smaller text, for a filter above a list. */
  small?: boolean;
}

/** Pick one of a few: words in a row, the chosen one underlined, like the ways to capture. */
export function Choices<V extends string>({ label, options, value, onChange, small }: ChoicesProps<V>) {
  const { colors } = useTheme();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 4 }}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: selected }}
            // The browser reads the chosen one from aria-checked; accessibilityState alone does not reach it.
            aria-checked={selected}
            // 44 high, and half the gap to the next choice on each side.
            hitSlop={{ top: 3, bottom: 3, left: 2, right: 2 }}
            onPress={() => onChange(option.value)}
            style={({ pressed }) => ({
              paddingTop: 7,
              paddingBottom: 6,
              paddingHorizontal: small ? 10 : 12,
              borderBottomWidth: 3,
              borderColor: selected ? colors.ink : "transparent",
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <T variant={small ? "body" : "lead"} weight="medium" color={selected ? colors.ink : colors.inkSoft}>
              {option.label}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Notice({ children, problem, style }: { children: ReactNode; problem?: boolean; style?: StyleProp<ViewStyle> }) {
  const { colors, radius } = useTheme();
  return (
    <View
      accessibilityRole={problem ? "alert" : undefined}
      style={[
        {
          paddingVertical: 12,
          paddingHorizontal: 14,
          borderRadius: Math.min(radius.card, 18),
          backgroundColor: colors.paperRaised,
          borderWidth: 1.5,
          borderColor: problem ? colors.alert : colors.line,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function Row({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12 }, style]}>{children}</View>;
}

export function Rule({ dashed }: { dashed?: boolean }) {
  const { colors } = useTheme();
  return <View style={{ borderTopWidth: 1, borderColor: colors.line, borderStyle: dashed ? "dashed" : "solid" }} />;
}

/** A collapsible section, like the web app's <details>. */
export function Disclosure({ title, children, onOpen, small }: { title: string; children: ReactNode; onOpen?: () => void; small?: boolean }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={small ? { paddingTop: 6 } : { borderTopWidth: 1, borderColor: colors.line, paddingVertical: 14 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={small ? { top: 13, bottom: 13 } : { top: 11, bottom: 11 }}
        onPress={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
        style={{ flexDirection: "row", justifyContent: "space-between", gap: 16 }}
      >
        <T variant={small ? "small" : "body"} weight={small ? "medium" : "semibold"} style={{ flex: 1 }}>
          {title}
        </T>
        <T soft variant={small ? "small" : "body"}>
          {open ? "−" : "+"}
        </T>
      </Pressable>
      {open && <Enter>{children}</Enter>}
    </View>
  );
}
