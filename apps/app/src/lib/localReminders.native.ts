import type { PushSettings, Reminder } from "@second-self/shared";
import { useRouter } from "expo-router";
import * as Notifications from "expo-notifications";
import { useEffect } from "react";
import { api } from "./api";
import { pushEnabled } from "./thisDevice";

// Reminders on the phone itself. When the server has no Apple key to push
// with, each scheduled reminder is also set as a local notification at its
// time, so it still arrives. One notification per reminder, named after it, so
// running this again never doubles anything up.

const PREFIX = "reminder-";
/** iOS keeps at most 64 pending local notifications; the soonest ones win. */
const MOST = 60;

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
        if (request.identifier.startsWith(PREFIX)) await Notifications.cancelScheduledNotificationAsync(request.identifier);
      }
      return;
    }

    const [{ reminders }, push] = await Promise.all([api<{ reminders: Reminder[] }>("/api/reminders"), api<PushSettings>("/api/push")]);
    const wanted = new Map<string, Reminder>();
    // When the server can push to iPhones it does the reminding, and a local copy would arrive twice.
    if (!push.ios) {
      const upcoming = reminders.filter((reminder) => reminder.status === "scheduled" && Date.parse(reminder.remind_at) > Date.now());
      upcoming.sort((a, b) => a.remind_at.localeCompare(b.remind_at));
      for (const reminder of upcoming.slice(0, MOST)) wanted.set(PREFIX + reminder.id, reminder);
    }

    for (const request of await Notifications.getAllScheduledNotificationsAsync()) {
      if (!request.identifier.startsWith(PREFIX)) continue;
      const reminder = wanted.get(request.identifier);
      const unchanged = reminder && request.content.title === reminder.title && request.content.data?.remind_at === reminder.remind_at;
      if (unchanged) wanted.delete(request.identifier);
      else await Notifications.cancelScheduledNotificationAsync(request.identifier);
    }

    for (const [identifier, reminder] of wanted) {
      await Notifications.scheduleNotificationAsync({
        identifier,
        content: { title: reminder.title, body: "A reminder you set in Second Self.", data: { reminder_id: reminder.id, remind_at: reminder.remind_at } },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(reminder.remind_at) },
      });
    }
  } catch {
    // No connection: whatever is already scheduled on the phone stays as it is.
  }
}

/** Where a tapped notification leads: a track's nudge to its page, anything else to Today. */
function tapTarget(response: Notifications.NotificationResponse): string {
  const trackId = response.notification.request.content.data?.track_id;
  return typeof trackId === "number" && Number.isInteger(trackId) ? `/tracks/${trackId}` : "/today";
}

/** Tapping a reminder, whether the app was open or not, opens Today; a track's nudge opens the track. */
export function useNotificationTaps(): void {
  const router = useRouter();
  useEffect(() => {
    const last = Notifications.getLastNotificationResponse();
    if (last) {
      Notifications.clearLastNotificationResponse();
      router.navigate(tapTarget(last));
    }
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => router.navigate(tapTarget(response)));
    return () => subscription.remove();
  }, [router]);
}
