import type { CoreMemoryDetail, MarkTrackDayRequest, Task, Track, TrackDayResult, TrackDetail, TrackGroup, TrackStatus, UpdateTrackRequest } from "@second-self/shared";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { api, ApiError, OfflineError } from "../lib/api";
import { dayAndMonth, fromISODate, today as phoneToday } from "../lib/dates";
import { syncLocalReminders } from "../lib/localReminders";
import { checkDay } from "../lib/trackMarks";
import { useForeground } from "../lib/useForeground";
import { addMonths, amountText, daysLeftText, isoWeekday, marksOf, monthDays, monthGrid, monthOf, numberText, parseAmount, shapeText, WEEKDAY_LETTERS, WEEKDAY_NAMES, type GridCell } from "../lib/tracks";
import { dayText, lowerFirst } from "../lib/when";
import { displayType, useTheme } from "../theme";
import { confirm } from "../ui/confirm";
import { Button, Field, LinkText, Notice, Row } from "../ui/controls";
import { DateInput } from "../ui/pickers";
import { Screen, useGo } from "../ui/Shell";
import { T } from "../ui/Text";
import { failureText, Quote } from "./SuggestionBlock";
import { Card, CELL_WORDS, Check, Chip, ProgressBar, RoundButton, SectionLabel, StatCard, useCellLook } from "./tracks/parts";
import { TrackForm } from "./tracks/TrackForm";

const STATUS_NOTES: Partial<Record<TrackStatus, string>> = {
  paused: "Paused. Nothing is asked of it, and it sends no nudge, until you resume it.",
  done: "Finished. It is kept as it was, and asks nothing more.",
  archived: "Archived. It is kept with every marked day, out of the list.",
};

/**
 * One track: where it stands, a month of days to look back on and correct,
 * and the ways to change it. A goal shows its steps instead of days.
 */
export function TrackPage() {
  const go = useGo();
  const theme = useTheme();
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number(params.id);
  // The month on show; null is the journal's current month (from the track's own today, never the phone's).
  const [month, setMonth] = useState<string | null>(null);
  const [detail, setDetail] = useState<TrackDetail | null>(null);
  const [groups, setGroups] = useState<TrackGroup[]>([]);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loadProblem, setLoadProblem] = useState<string | null>(null);

  // Only the latest request may show: an earlier month can answer last.
  const seq = useRef(0);
  // The month the days on show belong to; undefined before the first load.
  const shownMonth = useRef<string | null | undefined>(undefined);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    // Without a range the journal sends the last 35 days to its today, which holds all of this month so far.
    const range = month ? monthDays(month) : null;
    try {
      const next = await api<TrackDetail>(`/api/tracks/${id}${range ? `?from=${range.first}&to=${range.last}` : ""}`);
      if (mine !== seq.current) return;
      shownMonth.current = month;
      setDetail(next);
      setLoadProblem(null);
    } catch (error) {
      if (mine !== seq.current) return;
      if (shownMonth.current !== undefined && shownMonth.current !== month) {
        // Back to the month on show. That loads it again, which clears loadProblem, so the reason goes in `problem`.
        setProblem(error instanceof OfflineError ? "No connection. That month couldn't be loaded." : "That month couldn't be loaded.");
        setSelected(null);
        setMonth(shownMonth.current);
        return;
      }
      setLoadProblem(error instanceof ApiError && error.status === 404 ? "This track doesn't exist." : error instanceof OfflineError ? "No connection. This track will load when you're back online." : "This track couldn't be loaded.");
    }
  }, [id, month]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  // Back from the background (or a hidden browser tab): today may be another day.
  useForeground(() => void load());

  useEffect(() => {
    api<{ groups: TrackGroup[] }>("/api/track-groups")
      .then((result) => setGroups(result.groups))
      .catch(() => undefined);
  }, [editing]);

  // Changes go one at a time, each after the last has answered.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // A change that decides not to go through (the day moved on) answers false, with no problem to show.
  function enqueue(work: () => Promise<void | false>): Promise<boolean> {
    const next = queue.current.then(async () => {
      try {
        const done = await work();
        setProblem(null);
        return done !== false;
      } catch (error) {
        setProblem(failureText(error));
        return false;
      }
    });
    queue.current = next;
    return next;
  }

  const update = (body: UpdateTrackRequest) =>
    enqueue(async () => {
      const { track } = await api<{ track: Track }>(`/api/tracks/${id}`, { method: "PATCH", body });
      setDetail((current) => current && { ...current, track });
      // Paused, resumed or finished: the phone's own nudges follow.
      void syncLocalReminders();
    });

  /** Marks a day; "today" is the journal's today, checked first so a page left open overnight never marks yesterday. */
  const mark = (chosen: string, body: MarkTrackDayRequest) =>
    enqueue(async () => {
      let day = chosen;
      if (chosen === "today" && detail) {
        const checked = await checkDay(detail.track, phoneToday(), async () => (await api<TrackDetail>(`/api/tracks/${id}`)).track);
        if (checked.moved) {
          // A new day: show it, and mark nothing until asked again.
          setDetail((current) => current && { ...current, track: checked.track });
          // Back to the journal's month, which loads it again (or load it again here if already on it).
          if (month === null) void load();
          else setMonth(null);
          return false;
        }
        day = checked.day;
      }
      const result = await api<TrackDayResult>(`/api/tracks/${id}/days/${day}`, { method: "PUT", body });
      setDetail((current) => {
        if (!current) return current;
        const days = current.days.filter((item) => item.day !== day);
        if (result.day) days.push(result.day);
        days.sort((a, b) => a.day.localeCompare(b.day));
        return { ...current, track: result.track, days };
      });
      if (result.track.nudge_time) void syncLocalReminders();
    });

  const back = <LinkText variant="small" soft label="Back to tracks" onPress={() => go("/tracks")} style={{ alignSelf: "flex-start", marginBottom: 20 }} />;

  if (!detail) {
    return (
      <Screen>
        {back}
        {loadProblem && (
          <Notice>
            <T>{loadProblem}</T>
          </Notice>
        )}
      </Screen>
    );
  }

  const { track } = detail;
  const groupName = groups.find((group) => group.id === track.group_id)?.name;
  const started = track.started_on <= track.stats.today;
  const meta = [
    shapeText(track),
    groupName,
    track.kind === "goal" && track.target_date ? `by ${dayAndMonth(track.target_date)}` : null,
    `${started ? "since" : "starts"} ${dayAndMonth(track.started_on)}`,
    track.nudge_time && (track.kind === "daily" || track.kind === "weekly") ? `nudge at ${track.nudge_time}` : null,
    track.core_memory_id ? "also a core memory" : null,
  ].filter(Boolean);

  return (
    <Screen>
      {back}
      <T accessibilityRole="header" testID="track-page-title" style={displayType(theme, { fontSize: 40, lineHeight: 44, letterSpacing: -0.6 })}>
        {track.title}
      </T>
      {track.cue && <T testID="track-cue" style={{ marginTop: 6 }}>{track.cue}</T>}
      <T variant="small" soft testID="track-meta" style={{ marginTop: 6 }}>
        {meta.join(" · ")}
      </T>

      {STATUS_NOTES[track.status] && (
        <Notice style={{ marginTop: 16 }}>
          <T variant="small">
            {STATUS_NOTES[track.status]} <LinkText variant="small" label={track.status === "paused" ? "Resume" : "Bring it back"} onPress={() => void update({ status: "active" })} />
          </T>
        </Notice>
      )}
      {problem && (
        <Notice problem style={{ marginTop: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}

      {editing ? (
        <View style={{ marginTop: 24 }}>
          <TrackForm
            track={track}
            onCancel={() => setEditing(false)}
            onSaved={(saved) => {
              setDetail((current) => current && { ...current, track: saved });
              setEditing(false);
              void load();
              void syncLocalReminders();
            }}
          />
        </View>
      ) : track.kind === "goal" ? (
        <GoalBody detail={detail} onChanged={load} onMark={mark} enqueue={enqueue} />
      ) : (
        <>
          <Stats track={track} />
          <MonthCard
            track={track}
            month={month ?? monthOf(track.stats.today)}
            detail={detail}
            selected={selected}
            onSelect={(day) => setSelected(selected === day ? null : day)}
            onMonth={(next) => {
              setSelected(null);
              setProblem(null);
              setMonth(next);
            }}
          />
          {selected && <DayPanel key={selected} track={track} day={selected} detail={detail} onMark={(body) => mark(selected, body)} onClose={() => setSelected(null)} />}
        </>
      )}

      {!editing && track.notes && (
        <>
          <SectionLabel>Notes</SectionLabel>
          <T testID="track-notes">{track.notes}</T>
        </>
      )}

      {!editing && (
        <Row style={{ marginTop: 28 }}>
          <Button quiet label="Edit" onPress={() => setEditing(true)} />
          {track.status === "active" && <Button quiet label="Pause" onPress={() => void update({ status: "paused" })} />}
          {track.status === "paused" && <Button quiet label="Resume" onPress={() => void update({ status: "active" })} />}
          {(track.status === "active" || track.status === "paused") && (
            <Button
              quiet
              label="Finish"
              onPress={async () => {
                if (await confirm(`Finish ${track.title}? It is kept as it is and asks nothing more. You can bring it back.`, "Finish")) await update({ status: "done" });
              }}
            />
          )}
          {track.status !== "archived" && (
            <LinkText
              variant="small"
              soft
              label="Archive"
              onPress={async () => {
                if (await confirm(`Archive ${track.title}? It is kept with every marked day, out of the list, and can be brought back.`, "Archive")) await update({ status: "archived" });
              }}
            />
          )}
        </Row>
      )}
    </Screen>
  );
}

function Stats({ track }: { track: Track }) {
  const stats = track.stats;
  let cards: { value: string; of?: string; label: string; good?: boolean }[] = [];
  if (stats.kind === "daily") {
    cards = [
      { value: String(stats.current_streak), label: "day streak", good: stats.current_streak > 0 },
      { value: String(stats.best_streak), label: "best streak" },
      { value: String(stats.kept_last_30), of: "/30", label: "kept, last 30 days" },
    ];
  } else if (stats.kind === "avoid") {
    cards = [
      // The run counts today, as the best run does, so the two compare.
      { value: String(stats.current_run), label: stats.current_run === 1 ? "day without a slip" : "days without a slip", good: stats.current_run > 0 },
      { value: String(stats.best_run), label: "best run" },
      { value: String(stats.slips_last_30), label: stats.slips_last_30 === 1 ? "slip, last 30 days" : "slips, last 30 days" },
    ];
  } else if (stats.kind === "weekly") {
    cards = [
      { value: String(stats.week_count), of: `/${stats.week_target}`, label: "this week" },
      { value: String(stats.current_streak), label: `${stats.streak_unit} in a row`, good: stats.current_streak > 0 },
      { value: String(stats.best_streak), label: `best, in ${stats.streak_unit}` },
    ];
  }
  return (
    <View testID="track-stats" style={{ flexDirection: "row", gap: 8, marginTop: 20 }}>
      {cards.map((card) => (
        <StatCard key={card.label} {...card} />
      ))}
    </View>
  );
}

const longDay = (day: string) => `${WEEKDAY_NAMES[isoWeekday(day) - 1]} ${dayAndMonth(day)}`;

function MonthCard({ track, month, detail, selected, onSelect, onMonth }: { track: Track; month: string; detail: TrackDetail; selected: string | null; onSelect(day: string): void; onMonth(month: string): void }) {
  const look = useCellLook();
  const weeks = monthGrid(track, month, marksOf(detail.days));
  const title = fromISODate(`${month}-01`).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const canGoOn = month < monthOf(track.stats.today);
  const canGoBack = month > monthOf(track.started_on);
  const legend = track.kind === "avoid" ? "kept · slipped · ahead" : "kept · missed · ahead";

  return (
    <Card testID="month" style={{ marginTop: 12, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <RoundButton side={32} glyph="‹" label="The month before" disabled={!canGoBack} onPress={() => onMonth(addMonths(month, -1))} />
        <View style={{ alignItems: "center" }}>
          <T variant="small" weight="medium" testID="month-title">
            {title}
          </T>
          <T variant="small" soft style={{ fontSize: 11 }}>
            {legend}
          </T>
        </View>
        <RoundButton side={32} glyph="›" label="The month after" disabled={!canGoOn} onPress={() => onMonth(addMonths(month, 1))} />
      </View>
      <View style={{ flexDirection: "row", gap: 6 }}>
        {WEEKDAY_LETTERS.map((letter, index) => (
          <T key={index} variant="small" soft style={{ flex: 1, textAlign: "center", fontSize: 10 }}>
            {letter}
          </T>
        ))}
      </View>
      {weeks.map((week, row) => (
        <View key={row} style={{ flexDirection: "row", gap: 6 }}>
          {week.map((cell, column) => (cell ? <DayCell key={cell.day} cell={cell} selected={selected === cell.day} onPress={() => onSelect(cell.day)} look={look(cell.state, cell.today)} /> : <View key={column} style={{ flex: 1, height: 32 }} />))}
        </View>
      ))}
      <T variant="small" soft style={{ fontSize: 12 }}>
        {track.kind === "avoid" ? "Tap a day to mark a slip, or clear one, and add a note." : "Tap a day to mark it, or clear it, and add a note."}
      </T>
    </Card>
  );
}

function DayCell({ cell, selected, onPress, look }: { cell: GridCell; selected: boolean; onPress(): void; look: ReturnType<ReturnType<typeof useCellLook>> }) {
  const { colors } = useTheme();
  const style = {
    flex: 1,
    height: 32,
    borderRadius: 9,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    backgroundColor: look.backgroundColor,
    borderColor: selected ? colors.ink : look.borderColor,
    borderWidth: selected ? 2.5 : look.borderWidth,
    borderStyle: selected ? ("solid" as const) : look.borderStyle,
  };
  const number = (
    <T variant="small" color={look.text} weight={cell.today ? "semibold" : "regular"} style={{ fontSize: 11 }}>
      {cell.number}
    </T>
  );
  if (!cell.markable) return <View style={style}>{number}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${longDay(cell.day)}, ${CELL_WORDS[cell.state]}${cell.amount !== null ? `, ${numberText(cell.amount)}` : ""}`}
      accessibilityState={{ selected }}
      testID="day-cell"
      // Half the gap on each side (10 between weeks, 6 between days): any more would reach into the next day.
      hitSlop={{ top: 5, bottom: 5, left: 3, right: 3 }}
      onPress={onPress}
      style={({ pressed }) => [style, { opacity: pressed ? 0.75 : 1 }]}
    >
      {number}
    </Pressable>
  );
}

/** One day picked in the grid: mark it, clear it, and its note. */
function DayPanel({ track, day, detail, onMark, onClose }: { track: Track; day: string; detail: TrackDetail; onMark(body: MarkTrackDayRequest): Promise<boolean>; onClose(): void }) {
  const mark = detail.days.find((item) => item.day === day) ?? null;
  const counted = track.target_per_day !== null;
  const [amount, setAmount] = useState(mark?.amount !== null && mark?.amount !== undefined ? numberText(mark.amount) : "");
  const [note, setNote] = useState(mark?.note ?? "");
  const kept = counted ? (mark?.amount ?? 0) >= track.target_per_day! : mark?.state === "kept";
  const typed = parseAmount(amount);

  return (
    <Card testID="day-panel" style={{ marginTop: 10, gap: 12 }}>
      <Row style={{ justifyContent: "space-between" }}>
        <T weight="semibold" testID="day-panel-title">
          {longDay(day)}
        </T>
        <LinkText variant="small" soft label="Close" accessibilityLabel="Close the day" onPress={onClose} />
      </Row>
      {track.kind === "avoid" ? (
        <Row>
          {mark?.state === "slipped" ? <Button quiet label="Clear the slip" onPress={() => void onMark({ state: null })} /> : <Button quiet label="Mark a slip" onPress={() => void onMark({ state: "slipped" })} />}
          <T variant="small" soft>
            {mark?.state === "slipped" ? "Slipped." : "Kept: no slip."}
          </T>
        </Row>
      ) : counted ? (
        <Row style={{ alignItems: "flex-end" }}>
          <View style={{ width: 130 }}>
            <Field label={`Amount${track.unit ? `, ${track.unit}` : ""}`} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
          </View>
          <Button quiet label="Save amount" disabled={typed === null} onPress={() => void onMark(typed === 0 ? { state: null } : { amount: typed })} />
          {mark?.amount !== null && mark?.amount !== undefined && <LinkText variant="small" soft label="Clear" accessibilityLabel="Clear the amount" onPress={() => (setAmount(""), void onMark({ state: null }))} />}
          <T variant="small" soft style={{ width: "100%" }}>
            {kept ? "Kept: it reached" : "Kept once it reaches"} {amountText(track.target_per_day!, track.unit)}.
          </T>
        </Row>
      ) : (
        <Row>
          {kept ? <Button quiet label="Clear the mark" onPress={() => void onMark({ state: null })} /> : <Button label="Mark kept" onPress={() => void onMark({ state: "kept" })} />}
          <T variant="small" soft>
            {kept ? "Kept." : "Not marked."}
          </T>
        </Row>
      )}
      {mark?.source === "entry" && mark.moment && <FromJournal moment={mark.moment} onUndo={() => void onMark({ state: null })} />}
      <View style={{ gap: 8 }}>
        <Field label="Note for this day" value={note} onChangeText={setNote} placeholder="A line on how it went" />
        {note.trim() !== (mark?.note ?? "") && <Button quiet label="Save note" onPress={() => void onMark({ note: note.trim() || null })} />}
      </View>
    </Card>
  );
}

/**
 * A day an entry marked: the words that said so, a way to the entry, and Undo,
 * which clears the day (an entry's mark never replaced anything).
 */
function FromJournal({ moment, onUndo }: { moment: NonNullable<TrackDetail["days"][number]["moment"]>; onUndo(): void }) {
  const router = useRouter();
  return (
    <View testID="day-from-journal" style={{ gap: 8 }}>
      <Row style={{ columnGap: 12 }}>
        <T variant="small" weight="semibold">
          From your journal
        </T>
        <LinkText variant="small" soft label="Open the entry" accessibilityLabel="Open the passage that marked this day" onPress={() => router.navigate(`/entries/${moment.entry_id}?moment=${moment.moment_id}`)} />
        <LinkText variant="small" label="Undo" accessibilityLabel="Undo the mark your journal made" onPress={onUndo} />
      </Row>
      <Quote>{moment.quote}</Quote>
    </View>
  );
}

// --- goals -------------------------------------------------------------------------------

function GoalBody({ detail, onChanged, onMark, enqueue }: { detail: TrackDetail; onChanged(): Promise<void>; onMark(day: string, body: MarkTrackDayRequest): Promise<boolean>; enqueue(work: () => Promise<void | false>): Promise<boolean> }) {
  const theme = useTheme();
  const { track, steps } = detail;
  const stats = track.stats;
  const [adding, setAdding] = useState(false);
  const [stepTitle, setStepTitle] = useState("");
  const [stepDue, setStepDue] = useState<string | null>(null);
  const [more, setMore] = useState("");
  // The button and the keyboard's return key both add: one step at a time.
  const sending = useRef(false);
  if (stats.kind !== "goal") return null;

  const left = daysLeftText(stats.days_left);
  const todayMark = detail.days.find((day) => day.day === stats.today);
  const extra = parseAmount(more);

  async function addStep() {
    if (sending.current) return;
    sending.current = true;
    try {
      const ok = await enqueue(async () => {
        await api(`/api/tracks/${track.id}/steps`, { method: "POST", body: { title: stepTitle.trim(), due_on: stepDue } });
      });
      if (ok) {
        setStepTitle("");
        setStepDue(null);
        setAdding(false);
        await onChanged();
      }
    } finally {
      sending.current = false;
    }
  }

  async function toggle(step: Task) {
    const ok = await enqueue(async () => {
      await api(`/api/tasks/${step.id}`, { method: "PATCH", body: { status: step.status === "done" ? "open" : "done" } });
    });
    if (ok) await onChanged();
  }

  return (
    <>
      <Card testID="goal-progress" style={{ marginTop: 20, gap: 10, padding: 16 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
          <T style={displayType(theme, { fontSize: 34, lineHeight: 36, letterSpacing: -0.4 })} testID="goal-steps">
            {stats.steps_done}
            <T style={[displayType(theme, { fontSize: 20, lineHeight: 22, letterSpacing: 0 }), { color: theme.colors.inkSoft }]}> of {stats.steps_total} {stats.steps_total === 1 ? "step" : "steps"}</T>
          </T>
          {left && (
            <T variant="small" soft>
              {left}
            </T>
          )}
        </View>
        <ProgressBar thick value={stats.progress ?? 0} label={`Steps done: ${stats.steps_done} of ${stats.steps_total}`} />
        {track.target_value !== null && (
          <View style={{ gap: 8, marginTop: 6 }}>
            <T variant="small" testID="goal-value">
              {amountText(stats.value_total, null)} <T variant="small" soft>of {amountText(track.target_value, track.unit)}</T>
            </T>
            <ProgressBar value={stats.value_total / track.target_value} label={`Toward the total: ${numberText(stats.value_total)} of ${numberText(track.target_value)}`} />
            <Row style={{ alignItems: "flex-end" }}>
              <View style={{ width: 130 }}>
                <Field label={`Add today${track.unit ? `, ${track.unit}` : ""}`} value={more} onChangeText={setMore} keyboardType="decimal-pad" />
              </View>
              <Button
                quiet
                label="Add"
                accessibilityLabel="Add to the total"
                disabled={!extra}
                onPress={async () => {
                  if (!extra) return;
                  if (await onMark("today", { amount: (todayMark?.amount ?? 0) + extra })) setMore("");
                }}
              />
            </Row>
          </View>
        )}
      </Card>

      <SectionLabel>Steps</SectionLabel>
      {steps.length === 0 && (
        <T soft style={{ marginBottom: 8 }}>
          No steps yet. A step is a task: it shows on Today when it is due.
        </T>
      )}
      <View>
        {steps.map((step) => (
          <StepRow key={step.id} step={step} next={stats.next_step?.id === step.id} onToggle={() => void toggle(step)} />
        ))}
      </View>
      {adding ? (
        <View style={{ gap: 12, marginTop: 12 }}>
          <Field label="Step" value={stepTitle} onChangeText={setStepTitle} autoFocus onSubmitEditing={() => stepTitle.trim() && void addStep()} />
          <DateInput label="Due (optional)" value={stepDue} onChange={setStepDue} optional />
          <Row>
            <Button label="Add step" disabled={!stepTitle.trim()} onPress={() => void addStep()} />
            <Button quiet label="Cancel" onPress={() => setAdding(false)} />
          </Row>
        </View>
      ) : (
        <View style={{ marginTop: 12, alignSelf: "flex-start" }}>
          <Chip dashed label="+ Add a step" onPress={() => setAdding(true)} />
        </View>
      )}
      {track.core_memory_id !== null && <Origin memoryId={track.core_memory_id} />}
    </>
  );
}

function StepRow({ step, next, onToggle }: { step: Task; next: boolean; onToggle(): void }) {
  const { colors } = useTheme();
  const done = step.status === "done";
  const dropped = step.status === "dropped";
  return (
    <View testID="step" style={{ flexDirection: "row", gap: 12, alignItems: "center", minHeight: 44, paddingVertical: 6, borderBottomWidth: 1, borderColor: colors.line }}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: done, disabled: dropped }}
        aria-checked={done}
        accessibilityLabel={done ? `Mark as not done: ${step.title}` : `Mark as done: ${step.title}`}
        disabled={dropped}
        hitSlop={11}
        onPress={onToggle}
        style={{ width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: done ? colors.ok : "transparent", borderWidth: done ? 0 : 1.5, borderColor: next ? colors.ink : colors.inkSoft, opacity: dropped ? 0.4 : 1 }}
      >
        {done && <Check color={colors.paper} size={14} />}
      </Pressable>
      <T weight={next ? "medium" : "regular"} soft={done || dropped} style={{ flex: 1, textDecorationLine: dropped ? "line-through" : "none" }}>
        {step.title}
      </T>
      <T variant="small" soft style={{ fontSize: 12 }}>
        {dropped ? "dropped" : done ? "done" : next ? "next" : step.due_on ? lowerFirst(dayText(step.due_on)) : ""}
      </T>
    </View>
  );
}

/** The core memory a goal came from, with the first passage it stands on. */
function Origin({ memoryId }: { memoryId: number }) {
  const router = useRouter();
  const [memory, setMemory] = useState<CoreMemoryDetail | null>(null);
  useEffect(() => {
    api<CoreMemoryDetail>(`/api/memories/${memoryId}`)
      .then(setMemory)
      .catch(() => undefined);
  }, [memoryId]);
  if (!memory) return null;
  const first = memory.evidence[0];
  return (
    <View testID="goal-origin">
      <SectionLabel>Where it came from</SectionLabel>
      {first ? <Quote>{first.quote}</Quote> : <T>{memory.memory.statement}</T>}
      <T variant="small" soft style={{ marginTop: 8 }}>
        {memory.evidence.length === 1 ? "1 passage" : `${memory.evidence.length} passages`}
        {first ? `, the first from ${dayAndMonth(first.occurred_on)}` : ""}.{" "}
        <LinkText variant="small" label="Open the core memory" onPress={() => router.navigate(`/memories/${memoryId}`)} />
      </T>
    </View>
  );
}
