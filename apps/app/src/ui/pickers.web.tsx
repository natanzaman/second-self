import { useState, type CSSProperties } from "react";
import { View } from "react-native";
import { size, useTheme } from "../theme";
import { T } from "./Text";
import type { DateInputProps, TimeInputProps } from "./pickers.types";

// A day and a time of day, as labelled form fields. In the browser these are
// the browser's own date and time inputs, dressed like the other fields.

function useInputStyle(focused: boolean): CSSProperties {
  const { colors, dark, fonts, radius } = useTheme();
  return {
    minHeight: 46,
    // Focus shows as a heavier border in ink, whatever the look's line colour.
    padding: focused ? "9px 13px" : "10px 14px",
    border: `${focused ? 2.5 : 1.5}px solid ${focused ? colors.ink : colors.line}`,
    borderRadius: Math.min(radius.card, 23),
    backgroundColor: colors.paperRaised,
    color: colors.ink,
    fontFamily: fonts.regular,
    fontSize: size.body,
    boxSizing: "border-box",
    colorScheme: dark ? "dark" : "light",
    outline: "none",
  };
}

function Labelled({ label, type, value, onChange }: { label: string; type: "date" | "time"; value: string | null; onChange(value: string | null): void }) {
  const [focused, setFocused] = useState(false);
  const style = useInputStyle(focused);
  return (
    <View style={{ gap: 6 }}>
      <T variant="small" weight="semibold">
        {label}
      </T>
      <input
        type={type}
        aria-label={label}
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value || null)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={style}
      />
    </View>
  );
}

export function DateInput({ label, value, onChange }: DateInputProps) {
  return <Labelled label={label} type="date" value={value} onChange={onChange} />;
}

export function TimeInput({ label, value, onChange }: TimeInputProps) {
  return <Labelled label={label} type="time" value={value} onChange={onChange} />;
}
