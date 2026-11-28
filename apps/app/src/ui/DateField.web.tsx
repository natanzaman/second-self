import type { ReactNode } from "react";
import { View } from "react-native";
import { today } from "../lib/dates";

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

/**
 * Whatever is inside becomes a control that opens the browser's own date
 * picker: a real date input lies invisibly over it.
 */
export function DateField({ value, onChange, disabled, label, children, inline, allowFuture }: Props) {
  return (
    <label className="date-field" style={{ position: "relative", display: inline ? "inline-block" : "block", alignSelf: "flex-start", borderRadius: 8 }}>
      {/* The label is plain markup, so its contents need a view to lay out in. */}
      <View>{children}</View>
      <input
        type="date"
        aria-label={label}
        value={value}
        max={allowFuture ? undefined : today()}
        disabled={disabled}
        onChange={(event) => event.target.value && onChange(event.target.value)}
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer", border: 0, padding: 0, margin: 0 }}
      />
    </label>
  );
}
