import type { CreateEventRequest, CreateReminderRequest, CreateTaskRequest, PartOfDay, Reminder, ScheduleItem, Task } from "@second-self/shared";
import { useState } from "react";
import { View } from "react-native";
import { api } from "../../lib/api";
import { joinMoment, PART_NAMES, splitMoment } from "../../lib/when";
import { useTheme } from "../../theme";
import { Button, Choices, Field, LinkText, Row } from "../../ui/controls";
import { DateInput, TimeInput } from "../../ui/pickers";
import { T } from "../../ui/Text";
import { failureText } from "../SuggestionBlock";

// The small forms for things you add or change by hand. Each saves straight to
// the journal and tells its screen when it is done.

interface FormProps {
  /** The day being looked at: what a new item is dated when nothing else is said. */
  date: string;
  onDone(): void;
  onCancel(): void;
}

function useSaving(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function save(work: () => Promise<unknown>) {
    if (busy) return; // "Drop this task" is a link, with no disabled state
    setBusy(true);
    setProblem(null);
    try {
      await work();
      onDone();
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      setBusy(false);
    }
  }
  return { busy, problem, save };
}

function Problem({ text }: { text: string | null }) {
  const { colors } = useTheme();
  if (!text) return null;
  return (
    <T variant="small" weight="semibold" color={colors.alert} accessibilityRole="alert">
      {text}
    </T>
  );
}

export function TaskForm({ task, onDone, onCancel }: Omit<FormProps, "date"> & { task?: Task }) {
  const [title, setTitle] = useState(task?.title ?? "");
  const [dueOn, setDueOn] = useState<string | null>(task?.due_on ?? null);
  const { busy, problem, save } = useSaving(onDone);

  const body: CreateTaskRequest = { title: title.trim(), due_on: dueOn };
  return (
    <View style={{ gap: 14 }}>
      <Field label="Task" autoFocus value={title} onChangeText={setTitle} />
      <DateInput label="Due" value={dueOn} onChange={setDueOn} optional />
      <Row>
        <Button
          label={task ? "Save task" : "Add task"}
          disabled={busy || !title.trim()}
          onPress={() => void save(() => (task ? api(`/api/tasks/${task.id}`, { method: "PATCH", body }) : api("/api/tasks", { method: "POST", body })))}
        />
        <Button quiet label="Cancel" onPress={onCancel} />
        {task && task.status === "open" && (
          <LinkText label="Drop this task" onPress={() => void save(() => api(`/api/tasks/${task.id}`, { method: "PATCH", body: { status: "dropped" } }))} />
        )}
      </Row>
      <Problem text={problem} />
    </View>
  );
}

const PART_CHOICES: { value: PartOfDay | "none"; label: string }[] = [
  { value: "morning", label: PART_NAMES.morning },
  { value: "afternoon", label: PART_NAMES.afternoon },
  { value: "evening", label: PART_NAMES.evening },
  { value: "none", label: "Any time" },
];

export function EventForm({ date, item, onDone, onCancel }: FormProps & { item?: ScheduleItem }) {
  const [title, setTitle] = useState(item?.title ?? "");
  const [day, setDay] = useState<string | null>(item?.date ?? date);
  const [start, setStart] = useState<string | null>(item?.start_time ?? null);
  const [end, setEnd] = useState<string | null>(item?.end_time ?? null);
  const [part, setPart] = useState<PartOfDay | "none">(item?.part_of_day ?? "none");
  const { busy, problem, save } = useSaving(onDone);

  const body: CreateEventRequest = { title: title.trim(), date: day ?? date, start_time: start, end_time: start ? end : null, part_of_day: start || part === "none" ? null : part };
  return (
    <View style={{ gap: 14 }}>
      <Field label="What" autoFocus value={title} onChangeText={setTitle} />
      <Row style={{ alignItems: "flex-start" }}>
        <DateInput label="Day" value={day} onChange={setDay} />
        <TimeInput label="Starts" value={start} onChange={setStart} optional />
        {start && <TimeInput label="Ends" value={end} onChange={setEnd} optional />}
      </Row>
      {!start && <Choices label="Part of the day" options={PART_CHOICES} value={part} onChange={setPart} />}
      <Row>
        <Button
          label={item ? "Save" : "Add to the schedule"}
          disabled={busy || !title.trim() || !day}
          onPress={() => void save(() => (item ? api(`/api/events/${item.id}`, { method: "PATCH", body }) : api("/api/events", { method: "POST", body })))}
        />
        <Button quiet label="Cancel" onPress={onCancel} />
      </Row>
      <Problem text={problem} />
    </View>
  );
}

export function ReminderForm({ date, reminder, onDone, onCancel }: FormProps & { reminder?: Reminder }) {
  const existing = splitMoment(reminder?.remind_at);
  const [title, setTitle] = useState(reminder?.title ?? "");
  const [day, setDay] = useState<string | null>(existing.date ?? date);
  const [time, setTime] = useState<string | null>(existing.time);
  const { busy, problem, save } = useSaving(onDone);

  const ready = title.trim() !== "" && !!day && !!time;
  function submit() {
    if (!day || !time) return;
    const body: CreateReminderRequest = { title: title.trim(), remind_at: joinMoment(day, time) };
    void save(() => (reminder ? api(`/api/reminders/${reminder.id}`, { method: "PATCH", body }) : api("/api/reminders", { method: "POST", body })));
  }

  return (
    <View style={{ gap: 14 }}>
      <Field label="Remind me to" autoFocus value={title} onChangeText={setTitle} />
      <Row style={{ alignItems: "flex-start" }}>
        <DateInput label="Day" value={day} onChange={setDay} />
        <TimeInput label="Time" value={time} onChange={setTime} />
      </Row>
      <Row>
        <Button label={reminder ? "Save reminder" : "Add reminder"} disabled={busy || !ready} onPress={submit} />
        <Button quiet label="Cancel" onPress={onCancel} />
      </Row>
      <Problem text={problem} />
    </View>
  );
}
