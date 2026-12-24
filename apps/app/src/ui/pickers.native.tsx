import DateTimePicker from "@react-native-community/datetimepicker";
import { useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, View } from "react-native";
import { fromISODate, toISODate } from "../lib/dates";
import { clockText, dayText } from "../lib/when";
import { useTheme } from "../theme";
import { Button, LinkText } from "./controls";
import { T } from "./Text";
import type { DateInputProps, TimeInputProps } from "./pickers.types";

// A day and a time of day, as labelled form fields. On the phone each opens
// the system's own picker.

function toClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function fromClock(clock: string | null): Date {
  const date = new Date();
  const [hours, minutes] = (clock ?? "09:00").split(":").map(Number);
  date.setHours(hours, minutes, 0, 0);
  return date;
}

interface PickerProps {
  label: string;
  mode: "date" | "time";
  shown: string;
  value: Date;
  isSet: boolean;
  optional?: boolean;
  onPick(date: Date): void;
  onClear(): void;
}

function Picker({ label, mode, shown, value, isSet, optional, onPick, onClear }: PickerProps) {
  const { colors, dark, radius } = useTheme();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);

  return (
    <View style={{ gap: 6 }}>
      <T variant="small" weight="semibold">
        {label}
      </T>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label}: ${shown}`}
          onPress={() => {
            setDraft(value);
            setOpen(true);
          }}
          style={{ minHeight: 46, minWidth: 150, paddingVertical: 10, paddingHorizontal: 14, justifyContent: "center", borderWidth: 1.5, borderColor: colors.line, borderRadius: Math.min(radius.card, 23), backgroundColor: colors.paperRaised }}
        >
          <T soft={!isSet}>{shown}</T>
        </Pressable>
        {optional && isSet && <LinkText variant="small" label="Clear" onPress={onClear} />}
      </View>

      {open && Platform.OS === "android" && (
        <DateTimePicker
          mode={mode}
          value={value}
          onChange={(event, date) => {
            setOpen(false);
            if (event.type === "set" && date) onPick(date);
          }}
        />
      )}

      {Platform.OS === "ios" && (
        <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
          <View style={{ flex: 1, justifyContent: "center", padding: 20, backgroundColor: "rgba(0,0,0,0.35)" }}>
            {/* Beside the sheet, not around it: an accessible parent would hide the picker and its buttons from VoiceOver. */}
            <Pressable accessible={false} importantForAccessibility="no" onPress={() => setOpen(false)} style={StyleSheet.absoluteFill} />
            <View accessibilityViewIsModal style={{ borderRadius: 16, padding: 12, backgroundColor: colors.paperRaised }}>
              <DateTimePicker
                mode={mode}
                display={mode === "date" ? "inline" : "spinner"}
                themeVariant={dark ? "dark" : "light"}
                accentColor={colors.ink}
                value={draft}
                onChange={(_event, date) => date && setDraft(date)}
              />
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 12, paddingTop: 4 }}>
                <Button quiet label="Cancel" onPress={() => setOpen(false)} />
                <Button
                  label={mode === "date" ? "Use this date" : "Use this time"}
                  onPress={() => {
                    setOpen(false);
                    onPick(draft);
                  }}
                />
              </View>
            </View>
          </View>
        </Modal>
      )}
    </View>
  );
}

export function DateInput({ label, value, onChange, optional }: DateInputProps) {
  return (
    <Picker
      label={label}
      mode="date"
      shown={value ? dayText(value) : "No date"}
      value={value ? fromISODate(value) : new Date()}
      isSet={!!value}
      optional={optional}
      onPick={(date) => onChange(toISODate(date))}
      onClear={() => onChange(null)}
    />
  );
}

export function TimeInput({ label, value, onChange, optional }: TimeInputProps) {
  return (
    <Picker
      label={label}
      mode="time"
      shown={value ? clockText(value) : "No time"}
      value={fromClock(value)}
      isSet={!!value}
      optional={optional}
      onPick={(date) => onChange(toClock(date))}
      onClear={() => onChange(null)}
    />
  );
}
