import type { MarkTrackDayRequest, Track } from "@second-self/shared";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { dayAndMonth } from "../../lib/dates";
import { amountText, daysLeftText, keptToday, numberText, parseAmount, recentStrip, shapeText, standingText, todayAmount, WEEKDAY_NAMES, weekStrip } from "../../lib/tracks";
import { displayType, size, useTheme } from "../../theme";
import { LinkText, Row } from "../../ui/controls";
import { T } from "../../ui/Text";
import { Card, CELL_WORDS, Chip, DotRow, Problem, ProgressBar, RoundButton, TickButton, WeekRow } from "./parts";

export interface CardProps {
  track: Track;
  /** Marks today (the journal's today). */
  onMark(body: MarkTrackDayRequest): void;
  onOpen(): void;
  /** Whether today can be marked from here: a track due today. */
  markable: boolean;
  problem: string | null;
  busy: boolean;
}

/** A daily, avoid or weekly track on the Tracks tab: where it stands, and today's mark. */
export function TrackCard({ track, onMark, onOpen, markable, problem, busy }: CardProps) {
  const theme = useTheme();
  const { colors } = theme;
  const stats = track.stats;
  const started = track.started_on <= stats.today;
  const counted = track.target_per_day !== null;
  const kept = keptToday(track);

  let visual = null;
  if (stats.kind === "daily") {
    const cells = recentStrip(track);
    visual = <DotRow cells={cells} label={`The last 14 days: ${cells.filter((cell) => cell.state === "kept").length} kept`} />;
  } else if (stats.kind === "weekly") {
    const days = weekStrip(track);
    visual = <WeekRow days={days} label={`This week: ${days.map((day, index) => `${WEEKDAY_NAMES[index]} ${CELL_WORDS[day.state]}`).join(", ")}`} />;
  } else if (stats.kind === "avoid" && started) {
    visual = (
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}>
        <T testID="days-since" style={displayType(theme, { fontSize: 30, lineHeight: 32, letterSpacing: -0.4 })}>
          {stats.current_run}
        </T>
        <T variant="small" soft>
          {stats.current_run === 1 ? "day" : "days"} without a slip · best {stats.best_run}
        </T>
      </View>
    );
  }

  const standing = !started ? `Starts ${dayAndMonth(track.started_on)}` : stats.kind === "avoid" ? null : standingText(track);
  const good = stats.kind === "daily" && stats.current_streak > 0;

  return (
    <Card testID="track-card">
      <View style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
        <Pressable accessibilityRole="link" accessibilityLabel={`Open ${track.title}`} onPress={onOpen} style={({ pressed }) => ({ flex: 1, gap: 7, opacity: pressed ? 0.75 : 1 })}>
          <View style={{ flexDirection: "row", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
            <T weight="medium" testID="track-title">
              {track.title}
            </T>
            <T variant="small" soft style={{ fontSize: 12 }}>
              {shapeText(track)}
            </T>
          </View>
          {track.cue && <T variant="small" soft testID="track-cue" numberOfLines={2}>{track.cue}</T>}
          {visual}
          {standing && (
            <T variant="small" color={good ? colors.ok : colors.inkSoft} style={{ fontSize: 12 }} testID="track-standing">
              {standing}
            </T>
          )}
        </Pressable>
        {markable && stats.kind === "avoid" && (stats.today_state === "slipped" ? null : <Chip action label="Slipped" accessibilityLabel={`Slipped today: ${track.title}`} onPress={() => !busy && onMark({ state: "slipped" })} />)}
        {markable && stats.kind !== "avoid" && <TickButton kept={kept} disabled={busy} label={kept ? `Kept today, undo: ${track.title}` : `Mark kept today: ${track.title}`} onPress={() => onMark({ state: kept ? null : "kept" })} />}
      </View>
      {markable && stats.kind === "avoid" && stats.today_state === "slipped" && (
        <T variant="small" soft style={{ marginTop: 8 }}>
          Slipped today. <LinkText variant="small" label="Undo" accessibilityLabel={`Undo the slip: ${track.title}`} onPress={() => onMark({ state: null })} />
        </T>
      )}
      {markable && counted && <AmountRow track={track} busy={busy} onMark={onMark} />}
      <Problem text={problem} />
    </Card>
  );
}

/** A counted track's amount today: one less, the amount (tap to type it), one more. */
export function AmountRow({ track, busy, onMark }: { track: Track; busy: boolean; onMark(body: MarkTrackDayRequest): void }) {
  const { colors, fonts, radius } = useTheme();
  const amount = todayAmount(track) ?? 0;
  const [typing, setTyping] = useState<string | null>(null);
  const set = (value: number) => onMark(value <= 0 ? { state: null } : { amount: value });

  function finish() {
    if (typing === null) return;
    const value = parseAmount(typing);
    setTyping(null);
    if (value !== null && value !== amount) set(value);
  }

  return (
    <Row style={{ marginTop: 10, gap: 10 }}>
      <RoundButton side={36} glyph="−" label={`One less: ${track.title}`} disabled={busy || amount <= 0} onPress={() => set(Math.max(0, amount - 1))} />
      {typing === null ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Type today's amount: ${track.title}`} onPress={() => setTyping(numberText(amount))}>
          <T weight="medium" testID="track-amount">
            {numberText(amount)} <T soft>of {amountText(track.target_per_day!, track.unit)}</T>
          </T>
        </Pressable>
      ) : (
        <TextInput
          autoFocus
          accessibilityLabel={`Today's amount: ${track.title}`}
          value={typing}
          onChangeText={setTyping}
          onSubmitEditing={finish}
          onBlur={finish}
          keyboardType="decimal-pad"
          returnKeyType="done"
          style={{ width: 90, minHeight: 36, paddingHorizontal: 10, borderWidth: 2, borderColor: colors.ink, borderRadius: Math.min(radius.card, 18), color: colors.ink, fontFamily: fonts.regular, fontSize: size.body, backgroundColor: colors.paper }}
        />
      )}
      <RoundButton side={36} glyph="+" label={`One more: ${track.title}`} disabled={busy} onPress={() => set(amount + 1)} />
    </Row>
  );
}

/** A goal on the Tracks tab: progress, the next step, the days left. */
export function GoalCard({ track, onOpen }: { track: Track; onOpen(): void }) {
  const { colors, radius } = useTheme();
  const stats = track.stats;
  if (stats.kind !== "goal") return null;
  const left = daysLeftText(stats.days_left);
  const byValue = track.target_value !== null;
  const share = stats.progress ?? (byValue ? stats.value_total / track.target_value! : 0);
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Open ${track.title}`}
      testID="goal-card"
      onPress={onOpen}
      style={({ pressed }) => ({ backgroundColor: colors.paperRaised, borderRadius: Math.min(radius.card, 22), paddingVertical: 14, paddingHorizontal: 16, gap: 8, opacity: pressed ? 0.8 : 1 })}
    >
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
        <T weight="medium" style={{ flex: 1 }} testID="track-title">
          {track.title}
        </T>
        {left && (
          <T variant="small" soft style={{ fontSize: 12 }}>
            {left}
          </T>
        )}
      </View>
      <ProgressBar value={share} label={`${track.title}: ${Math.round(share * 100)}%`} />
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
        <T variant="small" soft style={{ fontSize: 12 }}>
          {stats.steps_total > 0 || !byValue ? standingText(track) : `${amountText(stats.value_total, null)} of ${amountText(track.target_value!, track.unit)}`}
        </T>
        {track.target_date && (
          <T variant="small" soft style={{ fontSize: 12 }}>
            by {dayAndMonth(track.target_date)}
          </T>
        )}
      </View>
      {stats.next_step && (
        <T variant="small">
          Next: <T variant="small" soft>{stats.next_step.title}</T>
        </T>
      )}
    </Pressable>
  );
}
