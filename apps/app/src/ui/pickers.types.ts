export interface DateInputProps {
  label: string;
  /** "YYYY-MM-DD", or null when none is set. */
  value: string | null;
  onChange(value: string | null): void;
  /** Offers a way to clear it. */
  optional?: boolean;
}

export interface TimeInputProps {
  label: string;
  /** "HH:MM" on a 24-hour clock, or null when none is set. */
  value: string | null;
  onChange(value: string | null): void;
  optional?: boolean;
}
