import type { PushSettings, Reminder, TrackList } from "@second-self/shared";
import { useRouter } from "expo-router";
import * as Notifications from "expo-notifications";
import { useEffect } from "react";
import { api } from "./api";
import { plannedNudges, tapTarget } from "./notifications";
import { pushEnabled } from "./thisDevice";

// Reminders and track nudges on the phone itself. When the server has no
// Apple key to push with, each scheduled reminder, and each track nudge for
// the week ahead, is also set as a local notification at its time, so it still
// arrives. One notification per reminder or per track and day, named after
// it, so running this again never doubles anything up.

const PREFIX = "reminder-";
const TRACK_PREFIX = "track-";
const ours = (identifier: string) => identifier.startsWith(PREFIX) || identifier.startsWith(TRACK_PREFIX);
/** iOS keeps at most 64 pending local notifications; the soonest ones win. */
const MOST = 60;

interface Wanted {
  title: string;
  body: string | null;
  at: string;
  data: Record<string, string | number>;
}

/** A reminder that fires while the app is open still shows as a banner. */
export function prepareNotifications(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  });
}

/**
 * Brings the phone's scheduled notifications in line with the journal's
 * reminders: new ones are scheduled, moved ones rescheduled, and ones that
 * were answered or called off are cancelled. It never asks for permission:
 * unless you have switched reminders on in Settings, it only clears its own.
 */
export async function syncLocalReminders(): Promise<void> {
  try {
    // Switched off (or never switched on): nothing of ours stays scheduled.
    if (!(await pushEnabled())) {
      for (const request of await Notifications.getAllScheduledNotificationsAsync()) {
        if (ours(request.identifier)) await Notifications.cancelScheduledNotificationAsync(request.identifier);
      }
      return;
    }

    const push = await api<PushSettings>("/api/push");
    const all: [string, Wanted][] = [];
    // When the server can push to iPhones it does the reminding and the nudging, and a local copy would arrive twice.
    if (!push.ios) {
      const [{ reminders }, { tracks }] = await Promise.all([api<{ reminders: Reminder[] }>("/api/reminders"), api<TrackList>("/api/tracks")]);
      for (const reminder of reminders) {
        if (reminder.status !== "scheduled" || Date.parse(reminder.remind_at) <= Date.now()) continue;
        all.push([PREFIX + reminder.id, { title: reminder.title, body: "A reminder you set in Second Self.", at: reminder.remind_at, data: { reminder_id: reminder.id, remind_at: reminder.remind_at } }]);
      }
      // The same as the journal's nudge: the track's title, and its cue when it has one.
      for (const nudge of plannedNudges(tracks, new Date())) {
        const at = nudge.at.toISOString();
        all.push([nudge.identifier, { title: nudge.title, body: nudge.cue, at, data: { track_id: nudge.track_id, url: `/tracks/${nudge.track_id}`, at } }]);
      }
    }
    all.sort((a, b) => a[1].at.localeCompare(b[1].at));
    const wanted = new Map(all.slice(0, MOST));

    for (const request of await Notifications.getAllScheduledNotificationsAsync()) {
      if (!ours(request.identifier)) continue;
      const item = wanted.get(request.identifier);
      const data = request.content.data as Record<string, unknown> | undefined;
      const unchanged = item && request.content.title === item.title && (request.content.body || null) === item.body && (data?.remind_at ?? data?.at) === item.at;
      if (unchanged) wanted.delete(request.identifier);
      else await Notifications.cancelScheduledNotificationAsync(request.identifier);
    }

    for (const [identifier, item] of wanted) {
      await Notifications.scheduleNotificationAsync({
        identifier,
        content: { title: item.title, ...(item.body ? { body: item.body } : {}), data: item.data },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(item.at) },
      });
    }
  } catch {
    // No connection: whatever is already scheduled on the phone stays as it is.
  }
}

/** On sign-out: nothing from the journal stays scheduled on this phone. */
export async function cancelLocalReminders(): Promise<void> {
  await Notifications.cancelAllScheduledNotificationsAsync();
}

/**
 * Where a tapped notification leads. A push's ids are under its payload's
 * `body`, which expo-notifications on iOS gives as content.data; the push's
 * whole payload (the trigger's) is read as well, in case data is empty.
 */
function target(response: Notifications.NotificationResponse): string {
  const { content, trigger } = response.notification.request;
  const payload = trigger && typeof trigger === "object" && "payload" in trigger ? (trigger as { payload?: unknown }).payload : undefined;
  return tapTarget(content.data, payload);
}

/** Tapping a reminder, whether the app was open or not, opens Today; a track's nudge opens the track. */
export function useNotificationTaps(): void {
  const router = useRouter();
  useEffect(() => {
    const last = Notifications.getLastNotificationResponse();
    if (last) {
      Notifications.clearLastNotificationResponse();
      router.navigate(target(last));
    }
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => router.navigate(target(response)));
    return () => subscription.remove();
  }, [router]);
}
