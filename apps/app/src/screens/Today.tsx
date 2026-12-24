import type { AcceptSuggestionsRequest, ExtractedItem, PartOfDay, Reminder, ScheduleItem, Suggestion, Task, Today as TodayData } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { api, OfflineError } from "../lib/api";
import { dayAndMonth, relativeDay, today, toISODate, weekday } from "../lib/dates";
import { setInboxCount, useInboxCount } from "../lib/inbox";
import { syncLocalReminders } from "../lib/localReminders";
import { shortQuote } from "../lib/quote";
import { useForeground } from "../lib/useForeground";
import { clockText, dayText, entryPhrase, lowerFirst, momentText, slotText } from "../lib/when";
import { displayType, size, useTheme } from "../theme";
import { Button, LinkText, Notice, Row } from "../ui/controls";
import { DateField } from "../ui/DateField";
import { Screen, useGo, useWide } from "../ui/Shell";
import { T } from "../ui/Text";
import { DecisionsDue } from "./decisions/DecisionsDue";
import { LettersReady } from "./letters/LettersReady";
import { OnThisDayBlock } from "./lookback/OnThisDayBlock";
import { failureText, SuggestionBlock } from "./SuggestionBlock";
import { EventForm, ReminderForm, TaskForm } from "./today/forms";
import { TracksBlock } from "./today/TracksBlock";

type Open = { form: "task"; task?: Task } | { form: "event"; item?: ScheduleItem } | { form: "reminder"; reminder?: Reminder } | null;

const PART_ORDER: PartOfDay[] = ["morning", "afternoon", "evening"];

/**
 * The day on one screen. In the morning, the plan you said or typed, to confirm
 * in one tap. During the day, what you accepted. In the evening, what your
 * entries say got done. It shows the day; it does not keep score.
 */
export function Today() {
  const router = useRouter();
  const go = useGo();
  const wide = useWide();
  const theme = useTheme();
  const { colors } = theme;
  const inbox = useInboxCount();
  const [date, setDate] = useState(today());
  const [data, setData] = useState<TodayData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const [confirming, setConfirming] = useState(false);

  // The day on show now, for answers that arrive after it changed.
  const wanted = useRef(date);
  // Another day was picked; otherwise the screen follows the calendar.
  const picked = useRef(false);
  // A form is open: moving to another day would close it and lose what was typed.
  const formOpen = useRef(false);
  formOpen.current = open !== null;

  const load = useCallback(async (day: string) => {
    try {
      const next = await api<TodayData>(`/api/today?date=${day}`);
      if (wanted.current !== day) return;
      setData(next);
      setInboxCount(next.inbox_count);
      setProblem(null);
    } catch (error) {
      if (wanted.current !== day) return;
      setProblem(error instanceof OfflineError ? "No connection. Your day will load when you're back online." : "Your day couldn't be loaded.");
    }
  }, []);

  const show = useCallback((day: string) => {
    wanted.current = day;
    setData(null);
    setOpen(null);
    setDate(day);
  }, []);

  /** The tab stays mounted overnight: moves on to the new day, unless another day was picked or a form is open. True when it moved. */
  const followToday = useCallback(() => {
    if (picked.current || formOpen.current || wanted.current === today()) return false;
    show(today());
    return true;
  }, [show]);

  useFocusEffect(
    useCallback(() => {
      // Moving on changes the date, which runs this again to load it.
      if (!followToday()) void load(date);
    }, [followToday, load, date]),
  );
  useForeground(followToday);

  function pick(day: string) {
    picked.current = day !== today();
    show(day);
  }

  /** Makes one change, then shows the day as the journal now has it. */
  async function change(path: string, method: "POST" | "PATCH", body?: unknown) {
    try {
      await api(path, { method, body: body ?? {} });
      setProblem(null);
      await load(wanted.current);
      void syncLocalReminders();
    } catch (error) {
      setProblem(failureText(error));
    }
  }

  const saved = () => {
    setOpen(null);
    void load(wanted.current);
    void syncLocalReminders();
  };

  const planned = data?.plan.flatMap((group) => group.suggestions.filter((suggestion) => suggestion.status === "pending")) ?? [];

  async function confirmPlan() {
    setConfirming(true);
    await change("/api/suggestions/accept", "POST", { ids: planned.map((suggestion) => suggestion.id) } satisfies AcceptSuggestionsRequest);
    setConfirming(false);
  }

  function planChanged(next: Suggestion) {
    setData((current) => current && { ...current, plan: current.plan.map((group) => ({ ...group, suggestions: group.suggestions.map((suggestion) => (suggestion.id === next.id ? next : suggestion)) })) });
    // An edited line was accepted on its own: it now belongs to the schedule.
    if (next.status === "accepted") void load(wanted.current);
  }

  // A form for something new is open (as opposed to one changing an existing line).
  const adding = (open?.form === "task" && !open.task) || (open?.form === "event" && !open.item) || (open?.form === "reminder" && !open.reminder);
  const isToday = date === today();
  const others = Math.max(0, inbox - planned.length);
  const schedule = data ? inOrder(data.schedule) : [];
  const reminders = data ? [...data.reminders].sort((a, b) => a.remind_at.localeCompare(b.remind_at)) : [];
  const empty = !!data && data.plan.length === 0 && data.schedule.length === 0 && data.tasks.length === 0 && data.reminders.length === 0 && data.accomplishments.length === 0;

  return (
    <Screen>
      {/* A wide screen has these in its rail; a phone reaches them from here. */}
      {!wide && (
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 18, marginBottom: 6 }}>
          <LinkText variant="small" label={inbox > 0 ? `Inbox, ${inbox} waiting` : "Inbox"} onPress={() => router.navigate("/inbox")} />
          <LinkText variant="small" label="Core memories" onPress={() => go("/memories")} />
          <LinkText variant="small" label="Settings" onPress={() => router.navigate("/settings")} />
        </View>
      )}
      <DateField allowFuture value={date} onChange={pick} label="Look at another day">
        <T variant="lead" weight="medium" soft>
          {relativeDay(date) ? `${relativeDay(date)}, ${weekday(date)}` : weekday(date)}
        </T>
        <T accessibilityRole="header" testID="today-date" style={[displayType(theme, { fontSize: size.display, lineHeight: size.display + 2, letterSpacing: -1.3 }), { marginTop: 2 }]}>
          {dayAndMonth(date)}
        </T>
      </DateField>
      {!isToday && <LinkText variant="small" label="Back to today" onPress={() => pick(today())} style={{ marginTop: 8, alignSelf: "flex-start" }} />}

      {problem && (
        <Notice style={{ marginTop: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}

      {isToday && <TracksBlock />}

      {data && others > 0 && (
        <T soft style={{ marginTop: 16 }}>
          {others === 1 ? "One suggestion is" : `${others} suggestions are`} waiting in the inbox. <LinkText label="Open the inbox" onPress={() => router.navigate("/inbox")} />
        </T>
      )}

      {data && data.plan.length > 0 && (
        <Part title={isToday ? "Your plan for today" : "Your plan for this day"}>
          {data.plan.map((group) => (
            <View key={group.entry_id} style={{ gap: 18 }}>
              <T variant="small" soft>
                From {group.suggestions[0]?.occurred_on ? entryPhrase(group.suggestions[0].occurred_on) : "an entry"}. Nothing is on your schedule until you confirm it.{" "}
                <LinkText variant="small" label="Open the entry" onPress={() => router.navigate(`/entries/${group.entry_id}`)} />
              </T>
              {group.suggestions.map((suggestion) => (
                <SuggestionBlock key={suggestion.id} suggestion={suggestion} onChange={planChanged} inPlan />
              ))}
            </View>
          ))}
          {planned.length > 0 && <Button label={planned.length === 1 ? "Confirm the plan" : `Confirm the plan, ${planned.length} things`} disabled={confirming} onPress={() => void confirmPlan()} style={{ marginTop: 4 }} />}
        </Part>
      )}

      {schedule.length > 0 && (
        <Part title="Schedule">
          {schedule.map((item) =>
            open?.form === "event" && open.item?.id === item.id ? (
              <EventForm key={item.id} date={date} item={item} onDone={saved} onCancel={() => setOpen(null)} />
            ) : (
              <Line key={item.id} testID="schedule-item" lead={slotText(item)} title={item.title} settled={item.status !== "planned"} source={item.done_source === "journal" ? item.done_moment : null}>
                {item.status === "planned" && (
                  <>
                    <LinkText variant="small" label="Done" accessibilityLabel={`Done: ${item.title}`} onPress={() => void change(`/api/events/${item.id}`, "PATCH", { status: "done" })} />
                    <LinkText variant="small" label="Skip" accessibilityLabel={`Skip: ${item.title}`} onPress={() => void change(`/api/events/${item.id}`, "PATCH", { status: "skipped" })} />
                    <LinkText variant="small" label="Edit" accessibilityLabel={`Edit: ${item.title}`} onPress={() => setOpen({ form: "event", item })} />
                  </>
                )}
                {item.status !== "planned" && (
                  <>
                    <T variant="small" weight="semibold" color={item.status === "done" ? colors.ok : colors.inkSoft}>
                      {item.status === "done" ? "Done" : "Skipped"}
                    </T>
                    <LinkText variant="small" label="Undo" accessibilityLabel={`Undo: ${item.title}`} onPress={() => void change(`/api/events/${item.id}`, "PATCH", { status: "planned" })} />
                  </>
                )}
              </Line>
            ),
          )}
        </Part>
      )}

      {data && data.tasks.length > 0 && (
        <Part title="Tasks">
          {data.tasks.map((task) =>
            open?.form === "task" && open.task?.id === task.id ? (
              <TaskForm key={task.id} task={task} onDone={saved} onCancel={() => setOpen(null)} />
            ) : (
              <TaskLine key={task.id} task={task} onToggle={() => void change(`/api/tasks/${task.id}`, "PATCH", { status: task.status === "done" ? "open" : "done" })} onEdit={() => setOpen({ form: "task", task })} />
            ),
          )}
        </Part>
      )}

      {data && data.reminders.length > 0 && (
        <Part title="Reminders">
          {reminders.map((reminder) =>
            open?.form === "reminder" && open.reminder?.id === reminder.id ? (
              <ReminderForm key={reminder.id} date={date} reminder={reminder} onDone={saved} onCancel={() => setOpen(null)} />
            ) : (
              <Line
                key={reminder.id}
                testID="reminder"
                lead={toISODate(new Date(reminder.remind_at)) === date ? clockText(clockOf(reminder.remind_at)) : momentText(reminder.remind_at)}
                title={reminder.title}
                settled={reminder.status === "acknowledged" || reminder.status === "cancelled"}
              >
                {reminder.status === "scheduled" && (
                  <>
                    <LinkText variant="small" label="Change" accessibilityLabel={`Change: ${reminder.title}`} onPress={() => setOpen({ form: "reminder", reminder })} />
                    <LinkText variant="small" label="Cancel" accessibilityLabel={`Cancel the reminder: ${reminder.title}`} onPress={() => void change(`/api/reminders/${reminder.id}`, "PATCH", { status: "cancelled" })} />
                  </>
                )}
                {reminder.status === "sent" && <LinkText variant="small" label="Got it" accessibilityLabel={`Got it: ${reminder.title}`} onPress={() => void change(`/api/reminders/${reminder.id}/acknowledge`, "POST")} />}
                {reminder.status === "acknowledged" && (
                  <T variant="small" weight="semibold" color={colors.ok}>
                    Got it
                  </T>
                )}
              </Line>
            ),
          )}
        </Part>
      )}

      {data && data.accomplishments.length > 0 && (
        <Part title="Got done">
          <T variant="small" soft>
            From what you wrote or said {isToday ? "today" : "that day"}.
          </T>
          {data.accomplishments.map((item) => (
            <Accomplishment key={item.id} item={item} onOpen={() => router.navigate(`/entries/${item.entry_id}?moment=${item.moment_id}`)} />
          ))}
        </Part>
      )}

      {empty && (
        <T soft testID="today-empty" style={{ marginTop: 28 }}>
          Nothing is planned for {isToday ? "today" : "this day"}.
        </T>
      )}

      {data && (
        <View style={{ marginTop: 28, paddingTop: 24, borderTopWidth: 1, borderColor: colors.line }}>
          {open?.form === "task" && !open.task && <TaskForm onDone={saved} onCancel={() => setOpen(null)} />}
          {open?.form === "event" && !open.item && <EventForm date={date} onDone={saved} onCancel={() => setOpen(null)} />}
          {open?.form === "reminder" && !open.reminder && <ReminderForm date={date} onDone={saved} onCancel={() => setOpen(null)} />}
          {!adding && (
            <Row>
              <Button quiet label="Add a task" onPress={() => setOpen({ form: "task" })} />
              <Button quiet label="Add to the schedule" onPress={() => setOpen({ form: "event" })} />
              <Button quiet label="Add a reminder" onPress={() => setOpen({ form: "reminder" })} />
            </Row>
          )}
        </View>
      )}

      {isToday && <LettersReady />}
      {isToday && <DecisionsDue />}
      {isToday && <OnThisDayBlock />}
    </Screen>
  );
}

/** "HH:MM" on this device's clock for an instant. */
function clockOf(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Timed items in time order, then the morning, afternoon and evening blocks, then anything left. */
function inOrder(items: ScheduleItem[]): ScheduleItem[] {
  const timed = items.filter((item) => item.start_time).sort((a, b) => a.start_time!.localeCompare(b.start_time!));
  const blocks = PART_ORDER.flatMap((part) => items.filter((item) => !item.start_time && item.part_of_day === part));
  const rest = items.filter((item) => !item.start_time && !item.part_of_day);
  return [...timed, ...blocks, ...rest];
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View accessibilityLabel={title} style={{ marginTop: 28, paddingTop: 24, borderTopWidth: 1, borderColor: colors.line, gap: 14 }}>
      <T accessibilityRole="header" variant="lead" weight="bold">
        {title}
      </T>
      {children}
    </View>
  );
}

interface LineProps {
  testID: string;
  /** The time, or part of the day, in the margin. */
  lead: string;
  title: string;
  /** Done, skipped, answered or called off: shown quieter. */
  settled: boolean;
  /** The passage that marked it done, when your journal did. */
  source?: { moment_id: number; entry_id: number; quote: string } | null;
  children: ReactNode;
}

function Line({ testID, lead, title, settled, source, children }: LineProps) {
  return (
    <View testID={testID} style={{ flexDirection: "row", gap: 16 }}>
      <T variant="small" soft style={{ width: 76, paddingTop: 3 }}>
        {lead}
      </T>
      <View style={{ flex: 1, gap: 4 }}>
        <T weight="medium" soft={settled}>
          {title}
        </T>
        {source && <FromJournal source={source} />}
        <Row style={{ rowGap: 2 }}>{children}</Row>
      </View>
    </View>
  );
}

/** Says plainly that the journal, not you, marked this done, and shows the words it went by. */
function FromJournal({ source }: { source: { moment_id: number; entry_id: number; quote: string } }) {
  const router = useRouter();
  // The quote is the whole passage; a line of it is enough here, and the link opens the rest.
  const quote = shortQuote(source.quote);
  return (
    <T variant="small" soft testID="from-journal">
      From what you wrote: "{quote}" <LinkText variant="small" label="Open the passage" onPress={() => router.navigate(`/entries/${source.entry_id}?moment=${source.moment_id}`)} />
    </T>
  );
}

function TaskLine({ task, onToggle, onEdit }: { task: Task; onToggle(): void; onEdit(): void }) {
  const { colors } = useTheme();
  const done = task.status === "done";
  return (
    <View testID="task" style={{ flexDirection: "row", gap: 14 }}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: done }}
        accessibilityLabel={done ? `Mark as not done: ${task.title}` : `Mark as done: ${task.title}`}
        hitSlop={10}
        onPress={onToggle}
        style={{ width: 24, height: 24, marginTop: 1, borderRadius: 12, borderWidth: 1.5, borderColor: done ? colors.ink : colors.inkSoft, backgroundColor: done ? colors.ink : "transparent", alignItems: "center", justifyContent: "center" }}
      >
        {done && <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: colors.paper }} />}
      </Pressable>
      <View style={{ flex: 1, gap: 4 }}>
        <T weight="medium" soft={done}>
          {task.title}
        </T>
        {done && task.done_source === "journal" && task.done_moment && <FromJournal source={task.done_moment} />}
        <Row style={{ rowGap: 2 }}>
          {!done && task.due_on && (
            <T variant="small" soft>
              Due {lowerFirst(dayText(task.due_on))}
            </T>
          )}
          {done ? (
            <LinkText variant="small" label="Undo" accessibilityLabel={`Undo: ${task.title}`} onPress={onToggle} />
          ) : (
            <LinkText variant="small" label="Edit" accessibilityLabel={`Edit: ${task.title}`} onPress={onEdit} />
          )}
        </Row>
      </View>
    </View>
  );
}

function Accomplishment({ item, onOpen }: { item: ExtractedItem; onOpen(): void }) {
  return (
    <View testID="accomplishment" style={{ gap: 2 }}>
      <T weight="medium">{item.text}</T>
      <T variant="small" soft>
        "{item.quote}" <LinkText variant="small" label="Open the passage" onPress={onOpen} />
      </T>
    </View>
  );
}
