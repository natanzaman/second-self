import type { TrackGroup } from "@second-self/shared";
import type { ReactNode } from "react";
import { Platform, Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Path } from "react-native-svg";
import { WEEKDAY_LETTERS, WEEKDAY_NAMES, type CellState } from "../../lib/tracks";
import { displayType, size, useTheme } from "../../theme";
import { Pop } from "../../ui/Pop";
import { T } from "../../ui/Text";

// The small pieces the Tracks screens share. Colours come from the look:
// kept is the look's `ok`, the open day and progress are ink, missed and
// planned days are drawn in its quiet line colour. Red (recording) and the
// marker (an unsure word) are never used here.

/** A small capitalised label over a section: "TODAY · 1 OF 3 KEPT". */
export function SectionLabel({ children, style }: { children: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ marginTop: 22, marginBottom: 8 }, style]}>
      <T accessibilityRole="header" variant="small" weight="semibold" soft style={{ fontSize: 12, letterSpacing: 1.2, textTransform: "uppercase" }}>
        {children}
      </T>
    </View>
  );
}

/** A raised card in the look's own corners. */
export function Card({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const { colors, radius } = useTheme();
  return (
    <View testID={testID} style={[{ backgroundColor: colors.paperRaised, borderRadius: Math.min(radius.card, 22), paddingVertical: 14, paddingHorizontal: 16 }, style]}>
      {children}
    </View>
  );
}

/** A tick: the path of a check mark. */
export function Check({ color, size: side = 20 }: { color: string; size?: number }) {
  return (
    <Svg width={side} height={side} viewBox="0 0 24 24" fill="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Path d="M5 12l5 5 9-10" stroke={color} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

/** The round button that marks today kept, filled once it is. */
export function TickButton({ kept, label, onPress, disabled, small }: { kept: boolean; label: string; onPress(): void; disabled?: boolean; small?: boolean }) {
  const { colors } = useTheme();
  const side = small ? 30 : 44;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: kept, disabled: !!disabled }}
      aria-checked={kept}
      accessibilityLabel={label}
      hitSlop={small ? 8 : 0}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        width: side,
        height: side,
        borderRadius: side / 2,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: kept ? colors.ok : "transparent",
        borderWidth: kept ? 0 : 1.5,
        borderColor: colors.ink,
        opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
      })}
    >
      <Pop signal={kept}>{kept && <Check color={colors.paper} size={small ? 16 : 20} />}</Pop>
    </Pressable>
  );
}

/** A pill: a group filter, a choice in a form, or (dashed, or `action`) a small action. */
export function Chip({ label, selected, onPress, dashed, action, accessibilityLabel, testID }: { label: string; selected?: boolean; onPress(): void; dashed?: boolean; action?: boolean; accessibilityLabel?: string; testID?: string }) {
  const { colors, radius } = useTheme();
  const isAction = dashed || action;
  return (
    <Pressable
      accessibilityRole={isAction ? "button" : "radio"}
      accessibilityState={isAction ? undefined : { checked: !!selected }}
      {...(isAction ? null : { "aria-checked": !!selected })}
      accessibilityLabel={accessibilityLabel ?? label}
      testID={testID}
      // 44 high; chips sit 6 or more apart, so this never covers the next one.
      hitSlop={{ top: 5, bottom: 5, left: 3, right: 3 }}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 34,
        paddingHorizontal: 14,
        borderRadius: Math.min(radius.button, 17),
        justifyContent: "center",
        backgroundColor: selected ? colors.ink : "transparent",
        borderWidth: selected ? 0 : 1,
        borderStyle: dashed ? "dashed" : "solid",
        borderColor: colors.line,
        opacity: pressed ? 0.75 : 1,
      })}
    >
      <T variant="small" weight="medium" color={selected ? colors.paper : colors.inkSoft}>
        {label}
      </T>
    </Pressable>
  );
}

/** The group chips: All (or None) and each group, plus anything after them. */
export function GroupChips({
  groups,
  value,
  onChange,
  noneLabel,
  label,
  children,
}: {
  groups: TrackGroup[];
  value: number | null;
  onChange(group: number | null): void;
  noneLabel: string;
  label: string;
  children?: ReactNode;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Chip label={noneLabel} selected={value === null} onPress={() => onChange(null)} />
      {groups.map((group) => (
        <Chip key={group.id} label={group.name} selected={value === group.id} onPress={() => onChange(group.id)} />
      ))}
      {children}
    </View>
  );
}

/** How far along: a thin bar in ink on the look's line colour. */
export function ProgressBar({ value, label, thick }: { value: number; label: string; thick?: boolean }) {
  const { colors } = useTheme();
  const height = thick ? 8 : 6;
  const share = Math.max(0, Math.min(1, value));
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(share * 100) }}
      style={{ height, borderRadius: height / 2, backgroundColor: colors.line, overflow: "hidden" }}
    >
      <View style={{ width: `${share * 100}%`, height, borderRadius: height / 2, backgroundColor: colors.ink }} />
    </View>
  );
}

/** A big number and what it counts. */
export function StatCard({ value, of, label, good, testID }: { value: string; of?: string; label: string; good?: boolean; testID?: string }) {
  const theme = useTheme();
  const { colors } = theme;
  return (
    <Card testID={testID} style={{ flex: 1, minWidth: 0, paddingHorizontal: 12, paddingVertical: 12 }}>
      <T style={[displayType(theme, { fontSize: 30, lineHeight: 32, letterSpacing: -0.4 }), { color: good ? colors.ok : colors.ink }]}>
        {value}
        {of && <T style={[displayType(theme, { fontSize: 18, lineHeight: 20, letterSpacing: 0 }), { color: colors.inkSoft }]}>{of}</T>}
      </T>
      <T variant="small" soft style={{ marginTop: 4, fontSize: 12 }}>
        {label}
      </T>
    </Card>
  );
}

/** How a day's dot or square is drawn. */
export function useCellLook(): (state: CellState, today?: boolean) => { backgroundColor: string; borderColor: string; borderWidth: number; borderStyle: "solid" | "dashed"; text: string } {
  const { colors } = useTheme();
  return (state, today) => {
    const ring = today ? { borderColor: colors.ink, borderWidth: 2, borderStyle: "solid" as const } : null;
    switch (state) {
      case "kept":
        return { backgroundColor: colors.ok, borderColor: colors.ok, borderWidth: 0, borderStyle: "solid", text: colors.paper, ...ring };
      case "slipped":
        return { backgroundColor: colors.inkSoft, borderColor: colors.inkSoft, borderWidth: 0, borderStyle: "solid", text: colors.paper, ...ring };
      case "missed":
        return { backgroundColor: "transparent", borderColor: colors.line, borderWidth: 1, borderStyle: "solid", text: colors.inkSoft, ...ring };
      case "open":
        return { backgroundColor: "transparent", borderColor: colors.ink, borderWidth: 1.5, borderStyle: "solid", text: colors.ink, ...ring };
      case "ahead":
        return { backgroundColor: "transparent", borderColor: colors.line, borderWidth: 1, borderStyle: "dashed", text: colors.inkSoft };
      case "rest":
        return { backgroundColor: "transparent", borderColor: "transparent", borderWidth: 0, borderStyle: "solid", text: colors.inkSoft, ...ring };
      case "before":
        return { backgroundColor: "transparent", borderColor: "transparent", borderWidth: 0, borderStyle: "solid", text: colors.line };
    }
  };
}

export const CELL_WORDS: Record<CellState, string> = {
  kept: "kept",
  slipped: "slipped",
  missed: "missed",
  open: "not yet",
  rest: "nothing planned",
  ahead: "to come",
  before: "before the start",
};

/** A row of small dots, one a day. */
export function DotRow({ cells, label }: { cells: { day: string; state: CellState }[]; label: string }) {
  const { colors } = useTheme();
  const look = useCellLook();
  return (
    <View accessible accessibilityLabel={label} style={{ flexDirection: "row", gap: 4, flexWrap: "wrap" }}>
      {cells.map((cell) => {
        const style = look(cell.state);
        // A day before the start is a faint point, so the row still reads as fourteen days.
        if (cell.state === "before") {
          return (
            <View key={cell.day} style={{ width: 12, height: 12, alignItems: "center", justifyContent: "center" }}>
              <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: colors.line }} />
            </View>
          );
        }
        return <View key={cell.day} style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: style.backgroundColor, borderColor: style.borderColor, borderWidth: style.borderWidth, borderStyle: style.borderStyle }} />;
      })}
    </View>
  );
}

/** Seven days with their letters; the planned ones ringed. */
export function WeekRow({ days, label }: { days: { day: string; letter: string; planned: boolean; today: boolean; state: CellState }[]; label: string }) {
  const { colors } = useTheme();
  const look = useCellLook();
  return (
    <View accessible accessibilityLabel={label} style={{ flexDirection: "row", gap: 6 }}>
      {days.map((day) => {
        const style = look(day.state, day.today);
        // A planned day not yet kept is ringed; an unplanned one has only its letter.
        const ring = day.state === "kept" || day.state === "slipped" ? style : day.planned || day.today ? { ...style, borderColor: day.today ? colors.ink : colors.inkSoft, borderWidth: 1.5, borderStyle: "solid" as const } : { ...style, borderColor: colors.line, borderWidth: 1, borderStyle: "dashed" as const };
        return (
          <View key={day.day} style={{ width: 22, alignItems: "center", gap: 3 }}>
            <T variant="small" soft={!day.today} weight={day.today ? "semibold" : "regular"} style={{ fontSize: 10, lineHeight: 13 }}>
              {day.letter}
            </T>
            <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: ring.backgroundColor, borderColor: ring.borderColor, borderWidth: ring.borderWidth, borderStyle: ring.borderStyle }} />
          </View>
        );
      })}
    </View>
  );
}

/** A round icon button with a single character: "+", "−". */
export function RoundButton({ label, glyph, onPress, disabled, side = 44, testID }: { label: string; glyph: string; onPress(): void; disabled?: boolean; side?: number; testID?: string }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      testID={testID}
      disabled={disabled}
      hitSlop={Math.max(0, (44 - side) / 2)}
      onPress={onPress}
      style={({ pressed }) => ({
        width: side,
        height: side,
        borderRadius: side / 2,
        borderWidth: 1,
        borderColor: colors.line,
        backgroundColor: colors.paperRaised,
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
      })}
    >
      <T style={{ fontSize: side > 36 ? size.h2 : size.lead, lineHeight: side > 36 ? 28 : 22, ...(Platform.OS === "web" ? { userSelect: "none" } : null) }}>{glyph}</T>
    </Pressable>
  );
}

/** One line of error text, as the forms show it. */
export function Problem({ text }: { text: string | null }) {
  const { colors } = useTheme();
  if (!text) return null;
  return (
    <T variant="small" weight="semibold" color={colors.alert} accessibilityRole="alert" style={{ marginTop: 8 }}>
      {text}
    </T>
  );
}

/** The seven days of the week as round toggles, Monday first: ISO weekdays 1 .. 7. `compact` fits them on one line in a card. */
export function WeekdayPicker({ days, onChange, label = "Which days", compact }: { days: number[]; onChange(days: number[]): void; label?: string; compact?: boolean }) {
  const side = compact ? 34 : 44;
  const { colors } = useTheme();
  return (
    <View accessibilityLabel={label} style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
      {WEEKDAY_LETTERS.map((letter, index) => {
        const day = index + 1;
        const on = days.includes(day);
        return (
          <Pressable
            key={day}
            accessibilityRole="checkbox"
            accessibilityLabel={WEEKDAY_NAMES[index]}
            accessibilityState={{ checked: on }}
            aria-checked={on}
            onPress={() => onChange(on ? days.filter((item) => item !== day) : [...days, day])}
            hitSlop={compact ? 5 : 0}
            style={({ pressed }) => ({ width: side, height: side, borderRadius: side / 2, borderWidth: 1, borderColor: colors.line, backgroundColor: on ? colors.ink : "transparent", alignItems: "center", justifyContent: "center", opacity: pressed ? 0.6 : 1 })}
          >
            <Pop signal={on}>
              <T variant="small" weight="medium" color={on ? colors.paper : colors.inkSoft}>
                {letter}
              </T>
            </Pop>
          </Pressable>
        );
      })}
    </View>
  );
}
