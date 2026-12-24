import type { LookBackDay, LookBackYear } from "@second-self/shared";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { AccessibilityInfo, Platform, Pressable, useWindowDimensions, View } from "react-native";
import { dayAndMonth, fromISODate, weekday } from "../../lib/dates";
import { dayLabel, monthCells, monthsOf, strengths, type MonthCell, type Strength } from "../../lib/lookBack";
import { useTheme } from "../../theme";
import { useWide } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { DayEntries } from "./DayEntries";

/** How solid the ink is at each strength. */
const INK: Record<Strength, number> = { 1: 0.25, 2: 0.48, 3: 0.72, 4: 1 };

/** A day on a phone: big enough for a thumb, and apart from the ones beside it. */
const CELL = 30;
const GAP = 5;

/**
 * Twelve small months, each day with an entry a square of ink. Pressing one
 * opens that day under its row of months. Wide, there are three to a row; on a
 * phone each has a row to itself, its name in the margin. Give it a `key` of
 * the year.
 */
export function YearGrid({ data, version }: { data: LookBackYear; version: number }) {
  const { colors } = useTheme();
  const wide = useWide();
  const perRow = wide ? 3 : 1;
  const [open, setOpen] = useState<string | null>(null);
  const toggle = useCallback((date: string) => setOpen((current) => (current === date ? null : date)), []);
  const days = useMemo(() => new Map(data.days.map((day) => [day.date, day])), [data.days]);
  const levels = useMemo(() => strengths(data.days), [data.days]);
  const months = monthsOf(data.year);
  // A day whose last entry has been archived or moved has no square left to close it with.
  const shown = open && days.has(open) ? open : null;

  return (
    <View style={{ gap: 22, marginTop: 20 }}>
      {Array.from({ length: 12 / perRow }, (_, row) => months.slice(row * perRow, (row + 1) * perRow)).map((row) => (
        <View key={row[0]} style={{ gap: 18 }}>
          <View style={{ flexDirection: "row", gap: 22 }}>
            {row.map((month) => (
              <Month key={month} beside={!wide} month={month} today={data.today} days={days} levels={levels} open={shown?.startsWith(month) ? shown : null} onToggle={toggle} />
            ))}
          </View>
          {shown && row.includes(shown.slice(0, 7)) && (
            <View testID="look-back-panel" style={{ paddingVertical: 18, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.line, gap: 14 }}>
              <PanelHeading key={shown} date={shown} />
              <DayEntries key={shown} date={shown} version={version} />
            </View>
          )}
        </View>
      ))}
    </View>
  );
}

/** Names the day that opened, and takes the focus, so a screen reader or a keyboard goes on from it. */
function PanelHeading({ date }: { date: string }) {
  const heading = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (!heading.current) return;
    if (Platform.OS === "web") (heading.current as unknown as HTMLElement).focus({ preventScroll: true });
    else AccessibilityInfo.sendAccessibilityEvent(heading.current, "focus");
  }, []);
  return (
    <View ref={heading} accessible tabIndex={-1} accessibilityRole="header">
      <T weight="semibold">{`${weekday(date)}, ${dayAndMonth(date)}`}</T>
    </View>
  );
}

interface MonthProps {
  /** Its name in the margin beside it, rather than above. */
  beside: boolean;
  month: string;
  today: string;
  days: Map<string, LookBackDay>;
  levels: Map<string, Strength>;
  /** The open day, when it is in this month. */
  open: string | null;
  onToggle(date: string): void;
}

const Month = memo(function Month({ beside, month, today, days, levels, open, onToggle }: MonthProps) {
  const weeks = useMemo(() => monthCells(month, today, days, levels), [month, today, days, levels]);
  const narrow = useWindowDimensions().width < 360;
  const ahead = month > today.slice(0, 7);
  return (
    <View style={beside ? { flex: 1, flexDirection: "row" } : { flex: 1 }}>
      <T variant="small" weight="medium" soft={ahead} numberOfLines={1} style={beside ? { flex: 1, maxWidth: 120, lineHeight: CELL } : { marginBottom: 5 }}>
        {fromISODate(`${month}-01`).toLocaleDateString(undefined, { month: beside && narrow ? "short" : "long" })}
      </T>
      {/* A month still to come is only its name on a phone, not a screenful of blanks. */}
      {!(beside && ahead) && (
        <View style={{ gap: GAP }}>
          {weeks.map((week, index) => (
            <View key={index} style={{ flexDirection: "row", gap: GAP }}>
              {week.map((cell, at) => {
                const place = beside ? fixed : shared;
                return cell?.day ? <Day key={at} cell={cell} day={cell.day} open={cell.date === open} place={place} onToggle={onToggle} /> : <Blank key={at} cell={cell} place={place} />;
              })}
            </View>
          ))}
        </View>
      )}
    </View>
  );
});

/** The size of a day: its own on a phone, a seventh of the month when wide. */
const fixed = { width: CELL, height: CELL } as const;
const shared = { flex: 1, aspectRatio: 1 } as const;
type Place = typeof fixed | typeof shared;

function Day({ cell, day, open, place, onToggle }: { cell: MonthCell; day: LookBackDay; open: boolean; place: Place; onToggle(date: string): void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID="look-back-day"
      accessibilityRole="button"
      accessibilityLabel={cell.today ? `Today, ${dayLabel(day)}` : dayLabel(day)}
      accessibilityState={{ expanded: open }}
      // The browser reads this one; accessibilityState alone does not reach it.
      aria-expanded={open}
      onPress={() => onToggle(cell.date)}
      style={({ pressed }) => [place, { opacity: pressed ? 0.6 : 1 }]}
    >
      {/* The open day is round, so it is told apart by its shape in every look. */}
      <View style={{ flex: 1, borderRadius: open ? 99 : 4, borderWidth: cell.today ? 1.5 : 0, borderColor: colors.ink, padding: cell.today ? 1.5 : 0 }}>
        <View style={{ flex: 1, borderRadius: open ? 99 : cell.today ? 1.5 : 4, backgroundColor: colors.ink, opacity: INK[cell.level || 1] }} />
      </View>
    </Pressable>
  );
}

/** A place with nothing to open: an empty day (a faint outline, today's in ink), a day to come, or no day at all. */
function Blank({ cell, place }: { cell: MonthCell | null; place: Place }) {
  const { colors } = useTheme();
  return (
    <View aria-hidden style={place}>
      {cell?.state === "empty" && <View style={{ flex: 1, borderRadius: 4, borderWidth: cell.today ? 1.5 : 1, borderColor: cell.today ? colors.ink : colors.line }} />}
    </View>
  );
}

/** What the strengths mean. */
export function InkKey() {
  const { colors } = useTheme();
  return (
    <View aria-hidden style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 20 }}>
      <T variant="small" soft style={{ marginRight: 4 }}>
        Less
      </T>
      {([1, 2, 3, 4] as const).map((level) => (
        <View key={level} style={{ width: 14, height: 14, borderRadius: 3, backgroundColor: colors.ink, opacity: INK[level] }} />
      ))}
      <T variant="small" soft style={{ marginLeft: 4 }}>
        More
      </T>
    </View>
  );
}
