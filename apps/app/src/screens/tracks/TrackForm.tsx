import { TRACK_KINDS, type CreateTrackGroupRequest, type CreateTrackRequest, type Track, type TrackGroup, type TrackKind, type UpdateTrackRequest } from "@second-self/shared";
import { useEffect, useRef, useState } from "react";
import { Pressable, Switch, View } from "react-native";
import { api } from "../../lib/api";
import { numberText, parseAmount, SHAPE_NAMES, WEEKDAY_LETTERS, WEEKDAY_NAMES } from "../../lib/tracks";
import { useTheme } from "../../theme";
import { Button, Field, LinkText, Row } from "../../ui/controls";
import { DateInput, TimeInput } from "../../ui/pickers";
import { T } from "../../ui/Text";
import { failureText } from "../SuggestionBlock";
import { Chip, GroupChips, Problem } from "./parts";

const SHAPE_HINTS: Record<TrackKind, string> = {
  daily: "Tick it daily",
  weekly: "Some days, or N a week",
  avoid: "Kept unless you slip",
  goal: "Steps toward a date",
};

/** The order the shapes are offered in. */
const SHAPE_ORDER: TrackKind[] = ["daily", "weekly", "avoid", "goal"];

interface Props {
  /** The track being changed; none to make a new one. */
  track?: Track;
  onSaved(track: Track): void;
  onCancel(): void;
}

/**
 * Making a track, or changing one: what it is, its shape (fixed once made),
 * the days or the count a week, an optional amount a day, a goal's date and
 * total, its group, and an optional nudge.
 */
export function TrackForm({ track, onSaved, onCancel }: Props) {
  const { colors } = useTheme();
  const [title, setTitle] = useState(track?.title ?? "");
  const [kind, setKind] = useState<TrackKind>(track?.kind ?? "daily");
  const [byDays, setByDays] = useState(track ? track.times_per_week === null : true);
  const [days, setDays] = useState<number[]>(track?.days_of_week ?? [1, 3, 5]);
  const [times, setTimes] = useState(track?.times_per_week ?? 3);
  const [counting, setCounting] = useState(track ? track.target_per_day !== null : false);
  const [count, setCount] = useState(track?.target_per_day !== null && track?.target_per_day !== undefined ? numberText(track.target_per_day) : "");
  const [unit, setUnit] = useState(track?.unit ?? "");
  const [targetDate, setTargetDate] = useState<string | null>(track?.target_date ?? null);
  const [byValue, setByValue] = useState(track ? track.target_value !== null : false);
  const [value, setValue] = useState(track?.target_value !== null && track?.target_value !== undefined ? numberText(track.target_value) : "");
  const [groups, setGroups] = useState<TrackGroup[]>([]);
  const [group, setGroup] = useState<number | null>(track?.group_id ?? null);
  const [newGroup, setNewGroup] = useState<string | null>(null);
  const [nudging, setNudging] = useState(!!track?.nudge_time);
  const [nudge, setNudge] = useState<string | null>(track?.nudge_time ?? "08:00");
  const [notes, setNotes] = useState(track?.notes ?? "");
  const [startedOn, setStartedOn] = useState<string | null>(track?.started_on ?? null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sending = useRef(false);

  useEffect(() => {
    api<{ groups: TrackGroup[] }>("/api/track-groups")
      .then((result) => setGroups(result.groups))
      .catch(() => undefined);
  }, []);

  const countable = kind === "daily" || kind === "weekly";
  const nudgeable = kind === "daily" || kind === "weekly";
  const countValue = parseAmount(count);
  const targetValue = parseAmount(value);

  /** What is still missing, in a line, or null when it can be saved. */
  function missing(): string | null {
    if (!title.trim()) return "Say what to track.";
    if (kind === "weekly" && byDays && days.length === 0) return "Choose at least one day.";
    if (countable && counting && !(countValue && countValue > 0)) return "Give the amount a day as a number.";
    if (kind === "goal" && byValue && !(targetValue && targetValue > 0)) return "Give the total as a number.";
    if (nudgeable && nudging && !nudge) return "Choose a time for the nudge.";
    return null;
  }

  function shapeFields() {
    const counted = countable && counting;
    const valued = kind === "goal" && byValue;
    return {
      target_per_day: counted ? countValue : null,
      unit: (counted || valued) && unit.trim() ? unit.trim() : null,
      days_of_week: kind === "weekly" && byDays ? [...days].sort((a, b) => a - b) : null,
      times_per_week: kind === "weekly" && !byDays ? times : null,
      target_date: kind === "goal" ? targetDate : null,
      target_value: valued ? targetValue : null,
    };
  }

  async function save() {
    if (sending.current || missing()) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const common = { title: title.trim(), group_id: group, notes: notes.trim() || null, nudge_time: nudgeable && nudging ? nudge : null, ...shapeFields() };
      const result = track
        ? await api<{ track: Track }>(`/api/tracks/${track.id}`, { method: "PATCH", body: { ...common, ...(startedOn ? { started_on: startedOn } : null) } satisfies UpdateTrackRequest })
        : await api<{ track: Track }>("/api/tracks", { method: "POST", body: { kind, ...common, ...(startedOn ? { started_on: startedOn } : null) } satisfies CreateTrackRequest });
      onSaved(result.track);
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  // Enter and a tap on "Add group" (or two quick taps) while the first is on its way make one group.
  const addingGroup = useRef(false);
  async function addGroup() {
    const name = newGroup?.trim();
    if (!name || addingGroup.current) return;
    addingGroup.current = true;
    try {
      const { group: made } = await api<{ group: TrackGroup }>("/api/track-groups", { method: "POST", body: { name } satisfies CreateTrackGroupRequest });
      setGroups((current) => [...current, made]);
      setGroup(made.id);
      setNewGroup(null);
      setProblem(null);
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      addingGroup.current = false;
    }
  }

  const label =(text: string) => (
    <T variant="small" weight="semibold">
      {text}
    </T>
  );
  const lack = missing();

  return (
    <View testID="track-form" style={{ gap: 20 }}>
      <Field label="What" value={title} onChangeText={setTitle} autoFocus={!track} placeholder={kind === "avoid" ? "No phone in bed" : kind === "goal" ? "Run a half marathon" : "Read 10 pages"} />

      <View style={{ gap: 8 }}>
        {label("Shape")}
        {track ? (
          <T soft testID="track-form-shape">
            {SHAPE_NAMES[track.kind]}. The shape stays as it was made.
          </T>
        ) : (
          <View accessibilityRole="radiogroup" accessibilityLabel="Shape" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {SHAPE_ORDER.filter((item) => (TRACK_KINDS as readonly string[]).includes(item)).map((item) => (
              <ShapeCard key={item} kind={item} selected={kind === item} onPress={() => setKind(item)} />
            ))}
          </View>
        )}
      </View>

      {kind === "weekly" && (
        <View style={{ gap: 8 }}>
          {label(byDays ? "Which days" : "How many days a week")}
          {byDays ? (
            <View accessibilityLabel="Which days" style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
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
                    onPress={() => setDays(on ? days.filter((item) => item !== day) : [...days, day])}
                    style={{ width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: colors.line, backgroundColor: on ? colors.ink : "transparent", alignItems: "center", justifyContent: "center" }}
                  >
                    <T variant="small" weight="medium" color={on ? colors.paper : colors.inkSoft}>
                      {letter}
                    </T>
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <View accessibilityRole="radiogroup" accessibilityLabel="How many days a week" style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
              {[1, 2, 3, 4, 5, 6, 7].map((number) => (
                <Chip key={number} label={String(number)} accessibilityLabel={`${number} a week`} selected={times === number} onPress={() => setTimes(number)} />
              ))}
            </View>
          )}
          <T variant="small" soft>
            or{" "}
            <LinkText
              variant="small"
              label={byDays ? `any ${times} days a week` : "on set days"}
              onPress={() => setByDays(!byDays)}
            />
          </T>
        </View>
      )}

      {kind === "goal" && (
        <View style={{ gap: 14 }}>
          <DateInput label="By when (optional)" value={targetDate} onChange={setTargetDate} optional />
          <Toggle label="Count toward a total" hint="Like 100 km or 12 books; you add to it as you go." value={byValue} onChange={setByValue} />
          {byValue && (
            <Row style={{ alignItems: "flex-start" }}>
              <View style={{ width: 120 }}>
                <Field label="Total" value={value} onChangeText={setValue} keyboardType="decimal-pad" placeholder="100" />
              </View>
              <View style={{ flex: 1, minWidth: 120 }}>
                <Field label="Unit (optional)" value={unit} onChangeText={setUnit} placeholder="km" />
              </View>
            </Row>
          )}
        </View>
      )}

      <View style={{ gap: 8 }}>
        {label("Group")}
        <GroupChips label="Group" groups={groups} value={group} onChange={setGroup} noneLabel="None">
          {newGroup === null && <Chip dashed label="+ New group" onPress={() => setNewGroup("")} />}
        </GroupChips>
        {newGroup !== null && (
          <Row style={{ alignItems: "flex-end" }}>
            <View style={{ flex: 1, minWidth: 160 }}>
              <Field label="New group" value={newGroup} onChangeText={setNewGroup} autoFocus onSubmitEditing={() => void addGroup()} placeholder="Health" />
            </View>
            <Button quiet label="Add group" disabled={!newGroup.trim()} onPress={() => void addGroup()} />
            <LinkText variant="small" soft label="Cancel" accessibilityLabel="Don't add a group" onPress={() => setNewGroup(null)} />
          </Row>
        )}
      </View>

      <View style={{ gap: 14, borderTopWidth: 1, borderColor: colors.line, paddingTop: 16 }}>
        {nudgeable && (
          <>
            <Toggle label="Nudge me" hint={nudging && nudge ? `${kind === "weekly" ? "On those days" : "Each day"} at ${nudge}, unless it's already kept.` : "A notification on the days it's due."} value={nudging} onChange={setNudging} />
            {nudging && <TimeInput label="Nudge at" value={nudge} onChange={setNudge} />}
          </>
        )}
        {countable && (
          <>
            <Toggle label="Count an amount" hint="Like minutes or glasses, instead of a tick." value={counting} onChange={setCounting} />
            {counting && (
              <Row style={{ alignItems: "flex-start" }}>
                <View style={{ width: 120 }}>
                  <Field label="A day" value={count} onChangeText={setCount} keyboardType="decimal-pad" placeholder="8" />
                </View>
                <View style={{ flex: 1, minWidth: 120 }}>
                  <Field label="Unit (optional)" value={unit} onChangeText={setUnit} placeholder="glasses" />
                </View>
              </Row>
            )}
          </>
        )}
        <Field label="Notes (optional)" value={notes} onChangeText={setNotes} multiline inputStyle={{ minHeight: 70, textAlignVertical: "top" }} />
        <DateInput label={track ? "Started" : "Starts (today if empty)"} value={startedOn} onChange={setStartedOn} optional={!track} />
      </View>

      <Row>
        <Button label={track ? "Save" : "Start tracking"} disabled={busy || !!lack} onPress={() => void save()} />
        <Button quiet label="Cancel" onPress={onCancel} />
      </Row>
      {lack && title.trim() !== "" && (
        <T variant="small" soft>
          {lack}
        </T>
      )}
      <Problem text={problem} />
    </View>
  );
}

function ShapeCard({ kind, selected, onPress }: { kind: TrackKind; selected: boolean; onPress(): void }) {
  const { colors, radius } = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={SHAPE_NAMES[kind]}
      accessibilityState={{ checked: selected }}
      aria-checked={selected}
      onPress={onPress}
      style={({ pressed }) => ({
        flexBasis: "47%",
        flexGrow: 1,
        paddingVertical: 12,
        paddingHorizontal: 14,
        gap: 3,
        borderRadius: Math.min(radius.card, 18),
        backgroundColor: colors.paperRaised,
        borderWidth: selected ? 2 : 1,
        borderColor: selected ? colors.ink : colors.line,
        opacity: pressed ? 0.8 : 1,
      })}
    >
      <T weight="medium">{SHAPE_NAMES[kind]}</T>
      <T variant="small" soft style={{ fontSize: 12 }}>
        {SHAPE_HINTS[kind]}
      </T>
    </Pressable>
  );
}

function Toggle({ label, hint, value, onChange }: { label: string; hint: string; value: boolean; onChange(value: boolean): void }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 16 }}>
      <View style={{ flex: 1 }}>
        <T>{label}</T>
        <T variant="small" soft>
          {hint}
        </T>
      </View>
      <Switch accessibilityLabel={label} value={value} onValueChange={onChange} trackColor={{ true: colors.ink, false: colors.line }} />
    </View>
  );
}
