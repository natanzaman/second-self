import type { SessionState, UpdateAccountRequest } from "@second-self/shared";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { api, ApiError, loadSession } from "../lib/api";
import { useTheme } from "../theme";
import { LinkText } from "../ui/controls";
import { Section } from "../ui/Shell";
import { T } from "../ui/Text";

// How an unanswered reminder nudges: how long it waits before notifying again,
// and after how many notifications it stops and becomes a check-in. Saved as
// soon as it changes; the rest of Settings never waits on it.

type Reminders = NonNullable<NonNullable<SessionState["user"]>["reminders"]>;

/** The steps offered for "Nudge again after", in minutes (the server takes 5 to 1440). */
const MINUTE_STEPS = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720, 1440];
const MIN_NUDGES = 1;
const MAX_NUDGES = 10;

function minutesLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hourWords = `${hours} hour${hours === 1 ? "" : "s"}`;
  return rest === 0 ? hourWords : `${hourWords} ${rest} minute${rest === 1 ? "" : "s"}`;
}

function countLabel(count: number): string {
  return `${count} notification${count === 1 ? "" : "s"}`;
}

function ordinal(count: number): string {
  const words = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
  return words[count - 1] ?? `${count}th`;
}

function stepMinutes(current: number, direction: 1 | -1): number {
  if (direction > 0) return MINUTE_STEPS.find((step) => step > current) ?? current;
  return [...MINUTE_STEPS].reverse().find((step) => step < current) ?? current;
}

export function ReminderSettings() {
  const { colors } = useTheme();
  const [shown, setShown] = useState<Reminders | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  /** The last values the server confirmed, to go back to when a save fails. */
  const confirmed = useRef<Reminders | null>(null);
  /** Changes made while a save is on its way, sent together as soon as it answers. */
  const pending = useRef<UpdateAccountRequest | null>(null);
  const sending = useRef(false);

  useFocusEffect(
    useCallback(() => {
      void loadSession()
        .then((session) => {
          if (sending.current) return; // a save is on its way; its answer will say
          const reminders = session.user?.reminders ?? null;
          confirmed.current = reminders;
          setShown(reminders);
          setUnreachable(false);
        })
        .catch(() => setUnreachable(true));
    }, []),
  );

  // Each change is sent at once. Saves go one at a time, so the last change
  // made is always the last one the journal stores.
  function save(change: UpdateAccountRequest, next: Reminders) {
    setShown(next);
    setNotice(null);
    pending.current = { ...pending.current, ...change };
    if (!sending.current) void send();
  }

  async function send() {
    sending.current = true;
    try {
      while (pending.current) {
        const body = pending.current;
        pending.current = null;
        const session = await api<SessionState>("/api/account", { method: "PATCH", body: body satisfies UpdateAccountRequest });
        confirmed.current = session.user?.reminders ?? null;
      }
      setShown(confirmed.current);
    } catch (error) {
      pending.current = null;
      setShown(confirmed.current);
      setNotice(error instanceof ApiError ? error.message : "The journal couldn't be reached, so that change wasn't saved. Try again when you're back online.");
    } finally {
      sending.current = false;
    }
  }

  if (!shown) {
    return unreachable ? (
      <Section title="Reminders">
        <T soft>No connection.</T>
      </Section>
    ) : null;
  }

  const atDefault = shown.nudge_minutes === shown.nudge_minutes_default && shown.max_nudges === shown.max_nudges_default;

  return (
    <Section title="Reminders">
      <T variant="small" soft style={{ marginBottom: 14 }}>
        When a reminder goes unanswered.
      </T>
      <View style={{ gap: 12 }}>
        <Stepper
          name="Nudge again after"
          value={minutesLabel(shown.nudge_minutes)}
          less={shown.nudge_minutes > MINUTE_STEPS[0]! ? () => save({ reminder_nudge_minutes: stepMinutes(shown.nudge_minutes, -1) }, { ...shown, nudge_minutes: stepMinutes(shown.nudge_minutes, -1) }) : null}
          more={shown.nudge_minutes < MINUTE_STEPS[MINUTE_STEPS.length - 1]! ? () => save({ reminder_nudge_minutes: stepMinutes(shown.nudge_minutes, 1) }, { ...shown, nudge_minutes: stepMinutes(shown.nudge_minutes, 1) }) : null}
          lessLabel="Sooner"
          moreLabel="Later"
        />
        <Stepper
          name="Stop after"
          value={countLabel(shown.max_nudges)}
          less={shown.max_nudges > MIN_NUDGES ? () => save({ reminder_max_nudges: shown.max_nudges - 1 }, { ...shown, max_nudges: shown.max_nudges - 1 }) : null}
          more={shown.max_nudges < MAX_NUDGES ? () => save({ reminder_max_nudges: shown.max_nudges + 1 }, { ...shown, max_nudges: shown.max_nudges + 1 }) : null}
          lessLabel="Fewer"
          moreLabel="More"
        />
      </View>
      <T variant="small" soft testID="reminder-last" style={{ marginTop: 14 }}>
        {shown.max_nudges === 1
          ? "If the first notification goes unanswered, the reminder stops and becomes a check-in in your inbox."
          : `If the ${ordinal(shown.max_nudges)} notification goes unanswered too, the reminder stops and becomes a check-in in your inbox.`}
      </T>
      {atDefault ? (
        <T variant="small" soft style={{ marginTop: 8 }}>
          These are the journal's defaults.
        </T>
      ) : (
        <LinkText
          variant="small"
          label={`Back to the default: ${minutesLabel(shown.nudge_minutes_default)}, ${countLabel(shown.max_nudges_default)}`}
          onPress={() =>
            save({ reminder_nudge_minutes: null, reminder_max_nudges: null }, { ...shown, nudge_minutes: shown.nudge_minutes_default, max_nudges: shown.max_nudges_default })
          }
          style={{ marginTop: 8, alignSelf: "flex-start" }}
        />
      )}
      {notice && (
        <T variant="small" weight="semibold" color={colors.record} accessibilityRole="alert" testID="reminder-notice" style={{ marginTop: 8 }}>
          {notice}
        </T>
      )}
    </Section>
  );
}

/** A value with a smaller and a bigger step either side, in the same row as the facts above it. */
function Stepper({ name, value, less, more, lessLabel, moreLabel }: { name: string; value: string; less: (() => void) | null; more: (() => void) | null; lessLabel: string; moreLabel: string }) {
  return (
    // Side by side like the facts above where there is room; on a narrow phone the steps wrap under the name.
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 20, rowGap: 6 }}>
      <T soft style={{ width: 150 }}>
        {name}
      </T>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <StepButton sign="−" label={`${name}: ${lessLabel.toLowerCase()}`} onPress={less} />
        <T weight="medium" accessibilityLabel={`${name}: ${value}`} accessibilityLiveRegion="polite" testID={name} style={{ minWidth: 112, textAlign: "center" }}>
          {value}
        </T>
        <StepButton sign="+" label={`${name}: ${moreLabel.toLowerCase()}`} onPress={more} />
      </View>
    </View>
  );
}

function StepButton({ sign, label, onPress }: { sign: string; label: string; onPress: (() => void) | null }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !onPress }}
      disabled={!onPress}
      onPress={onPress ?? undefined}
      hitSlop={6}
      style={({ pressed }) => ({
        width: 38,
        height: 38,
        borderRadius: 19,
        borderWidth: 1.5,
        borderColor: colors.line,
        alignItems: "center",
        justifyContent: "center",
        opacity: !onPress ? 0.35 : pressed ? 0.7 : 1,
      })}
    >
      <T weight="semibold" variant="lead">
        {sign}
      </T>
    </Pressable>
  );
}
