import type { PushSettings, RegisterDeviceRequest, UnregisterDeviceRequest } from "@second-self/shared";
import { api } from "./api";
import { letterDraft } from "./letterDraft.web";

// What only a particular device can do. In the browser: receiving reminders as
// web push through the service worker, and downloading the export.

export type PushResult = "enabled" | "denied" | "unavailable" | "no_key";

/** False where the browser has no web push at all (for example Safari on an iPhone before the app is on the home screen). */
export const pushAvailable = typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** What the notifications switch is called on this kind of device. */
export const pushLabel = "Send reminders to this browser";

async function subscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** True when this browser is subscribed and still allowed to show notifications. */
export async function pushEnabled(): Promise<boolean> {
  if (!pushAvailable || Notification.permission !== "granted") return false;
  return (await subscription()) !== null;
}

/**
 * Subscribes this browser to web push and registers the subscription with the
 * journal. Permission is asked for here, when you turn the switch on, and
 * nowhere else.
 */
export async function enablePush(): Promise<PushResult> {
  if (!pushAvailable) return "unavailable";
  const settings = await api<PushSettings>("/api/push");
  if (!settings.web_public_key) return "no_key";

  // The service worker shows the notification, so there must be one (there is none on the development server).
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) return "unavailable";

  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission !== "granted") return "denied";

  const current = (await registration.pushManager.getSubscription()) ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: settings.web_public_key }));
  const body: RegisterDeviceRequest = { platform: "web", push_token: JSON.stringify(current), name: browserName() };
  await api("/api/devices", { method: "POST", body });
  return "enabled";
}

/** Stops reminders reaching this browser: the journal forgets the subscription, then the browser drops it. */
export async function disablePush(): Promise<"off" | "system"> {
  const current = await subscription();
  if (current) {
    const body: UnregisterDeviceRequest = { push_token: JSON.stringify(current) };
    // If the journal cannot be reached, unsubscribing still stops delivery: the push service refuses its sends.
    await api("/api/devices", { method: "DELETE", body }).catch(() => undefined);
    await current.unsubscribe();
  }
  return "off";
}

function browserName(): string {
  const agent = navigator.userAgent;
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "Browser";
  const system = /Mac OS X/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /Android/.test(agent) ? "Android" : /iPhone|iPad/.test(agent) ? "iPhone" : /Linux/.test(agent) ? "Linux" : "";
  return system ? `${browser} on ${system}` : browser;
}

/** The browser follows the link with the session cookie and saves the zip itself. */
export async function exportEverything(): Promise<void> {
  const link = document.createElement("a");
  link.href = "/api/export";
  link.download = "";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/**
 * On sign-out: the unsent letter goes, and the browser drops its push subscription. The journal is not told
 * first, so that signing out never waits on it; the push service refuses its sends.
 */
export async function clearThisDevice(): Promise<void> {
  await letterDraft.remove();
  if (pushAvailable) await (await subscription())?.unsubscribe();
}
