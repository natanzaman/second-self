import DateTimePicker from "@react-native-community/datetimepicker";
import { useState, type ReactNode } from "react";
import { Modal, Platform, Pressable, View } from "react-native";
import { fromISODate, toISODate } from "../lib/dates";
import { useTheme } from "../theme";
import { Button } from "./controls";

interface Props {
  value: string;
  onChange(date: string): void;
  disabled?: boolean;
  label: string;
  children: ReactNode;
  inline?: boolean;
  /** Days after today can be chosen (a plan or a due date). Entries are never dated in the future. */
  allowFuture?: boolean;
}

/** Whatever is inside becomes a control that opens the system calendar. */
export function DateField({ value, onChange, disabled, label, children, allowFuture }: Props) {
  const { colors, dark } = useTheme();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={disabled}
        onPress={() => {
          setDraft(value);
          setOpen(true);
        }}
        style={{ alignSelf: "flex-start" }}
      >
        {children}
      </Pressable>

      {open && Platform.OS === "android" && (
        <DateTimePicker
          mode="date"
          value={fromISODate(value)}
          maximumDate={allowFuture ? undefined : new Date()}
          onChange={(event, date) => {
            setOpen(false);
            if (event.type === "set" && date) onChange(toISODate(date));
          }}
        />
      )}

      {Platform.OS === "ios" && (
        <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
          <Pressable accessibilityLabel="Close the calendar" onPress={() => setOpen(false)} style={{ flex: 1, justifyContent: "center", padding: 20, backgroundColor: "rgba(0,0,0,0.35)" }}>
            <Pressable onPress={() => undefined} style={{ borderRadius: 16, padding: 12, backgroundColor: colors.paperRaised }}>
              <DateTimePicker
                mode="date"
                display="inline"
                themeVariant={dark ? "dark" : "light"}
                accentColor={colors.ink}
                value={fromISODate(draft)}
                maximumDate={allowFuture ? undefined : new Date()}
                onChange={(_event, date) => date && setDraft(toISODate(date))}
              />
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 12, paddingTop: 4 }}>
                <Button quiet label="Cancel" onPress={() => setOpen(false)} />
                <Button
                  label="Use this date"
                  onPress={() => {
                    setOpen(false);
                    if (draft !== value) onChange(draft);
                  }}
                />
              </View>
            </Pressable>
          </Pressable>
        </Modal>
      )}
    </>
  );
}
