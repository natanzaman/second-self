import type { RegisterDeviceRequest } from "@second-self/shared";
import * as Device from "expo-device";
import { File, Paths } from "expo-file-system";
import * as Notifications from "expo-notifications";
import * as Sharing from "expo-sharing";
import { Platform } from "react-native";
import { absoluteUrl, api, authHeaders } from "./api";
import { getItem, setItem } from "./storage";

// What only the phone can do: registering for native push, and handing the
// export to the share sheet.

const REGISTERED = "push-registered";

export const pushAvailable = true;

/** True once this phone has been registered with the journal. */
export async function pushEnabled(): Promise<boolean> {
  if ((await getItem(REGISTERED)) !== "1") return false;
  return (await Notifications.getPermissionsAsync()).granted;
}

/**
 * Asks for permission (only when you turn the switch on, never at launch) and
 * registers this phone's push token with the journal. Phase 1 sends nothing;
 * this is the plumbing later phases use for reminders.
 */
export async function enablePush(): Promise<"enabled" | "denied" | "unavailable"> {
  if (!Device.isDevice) return "unavailable"; // a simulator has no push token

  const current = await Notifications.getPermissionsAsync();
  const permission = current.granted ? current : await Notifications.requestPermissionsAsync();
  if (!permission.granted) return "denied";

  const token = await Notifications.getDevicePushTokenAsync();
  const body: RegisterDeviceRequest = {
    platform: Platform.OS === "ios" ? "ios" : "android",
    push_token: String(token.data),
    name: Device.deviceName ?? undefined,
  };
  await api("/api/devices", { method: "POST", body });
  await setItem(REGISTERED, "1");
  return "enabled";
}

/** Downloads the zip with this phone's session, then opens the share sheet so you choose where it goes. */
export async function exportEverything(): Promise<void> {
  const target = new File(Paths.cache, `second-self-export-${new Date().toISOString().slice(0, 10)}.zip`);
  if (target.exists) target.delete();
  const file = await File.downloadFileAsync(absoluteUrl("/api/export"), target, { headers: authHeaders() });
  await Sharing.shareAsync(file.uri, { mimeType: "application/zip", dialogTitle: "Your journal export", UTI: "public.zip-archive" });
}
