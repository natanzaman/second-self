import type { RegisterDeviceRequest, UnregisterDeviceRequest } from "@second-self/shared";
import * as Device from "expo-device";
import { File, Paths } from "expo-file-system";
import * as Notifications from "expo-notifications";
import * as Sharing from "expo-sharing";
import { Platform } from "react-native";
import { absoluteUrl, api, authHeaders } from "./api";
import { letterDraft } from "./letterDraft.native";
import { BOOK_PREFIX } from "./openBook.native";
import { getItem, removeItem, setItem } from "./storage";

// What only the phone can do: receiving reminders as notifications, and
// handing the export to the share sheet.

export type PushResult = "enabled" | "denied" | "unavailable" | "no_key";

const REGISTERED = "push-registered";
const TOKEN = "push-token";
const EXPORT_PREFIX = "second-self-export-";

export const pushAvailable = true;

/** What the notifications switch is called on this kind of device. */
export const pushLabel = "Send reminders to this phone";

/** True once you have switched reminders on for this phone and notifications are still allowed. */
export async function pushEnabled(): Promise<boolean> {
  if ((await getItem(REGISTERED)) !== "1") return false;
  return (await Notifications.getPermissionsAsync()).granted;
}

/**
 * Asks for permission (only when you turn the switch on, never at launch) and
 * registers this phone's push token with the journal, so reminders can be
 * pushed to it once the server has an Apple key. Until then the app schedules
 * each reminder on the phone itself (lib/localReminders), which needs only the
 * permission. A simulator has no push token, so there it is permission alone.
 */
export async function enablePush(): Promise<PushResult> {
  const current = await Notifications.getPermissionsAsync();
  const permission = current.granted ? current : await Notifications.requestPermissionsAsync();
  if (!permission.granted) return "denied";

  if (Device.isDevice) {
    const token = await Notifications.getDevicePushTokenAsync();
    const body: RegisterDeviceRequest = {
      platform: Platform.OS === "ios" ? "ios" : "android",
      push_token: String(token.data),
      name: Device.deviceName ?? undefined,
    };
    await api("/api/devices", { method: "POST", body });
    await setItem(TOKEN, body.push_token);
  }
  await setItem(REGISTERED, "1");
  return "enabled";
}

/**
 * Stops reminders reaching this phone: the app stops scheduling them here, and
 * the journal forgets this phone's push token so the server stops sending.
 * An app cannot withdraw its own notification permission, so if the journal
 * could not be told, the Settings app is the way to be sure: hence "system".
 */
export async function disablePush(): Promise<"off" | "system"> {
  await removeItem(REGISTERED);
  const token = await getItem(TOKEN);
  if (!token) return "off";
  try {
    const body: UnregisterDeviceRequest = { push_token: token };
    await api("/api/devices", { method: "DELETE", body });
    await removeItem(TOKEN);
    return "off";
  } catch {
    return "system";
  }
}

/** Downloads the zip with this phone's session, then opens the share sheet so you choose where it goes. */
export async function exportEverything(): Promise<void> {
  const target = new File(Paths.cache, `${EXPORT_PREFIX}${new Date().toISOString().slice(0, 10)}.zip`);
  if (target.exists) target.delete();
  const file = await File.downloadFileAsync(absoluteUrl("/api/export"), target, { headers: authHeaders() });
  await Sharing.shareAsync(file.uri, { mimeType: "application/zip", dialogTitle: "Your journal export", UTI: "public.zip-archive" });
}

/** On sign-out: the unsent letter goes, and the exports and books left in the cache folder for the share sheet. */
export async function clearThisDevice(): Promise<void> {
  await letterDraft.remove();
  for (const item of Paths.cache.list()) {
    if (item instanceof File && (item.name.startsWith(EXPORT_PREFIX) || item.name.startsWith(BOOK_PREFIX))) item.delete();
  }
}
