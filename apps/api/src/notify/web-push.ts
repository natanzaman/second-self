import { generateRequestDetails, type PushSubscription } from "web-push";
import { config } from "../config";
import type { Channel, Delivery, PushMessage } from "./index";

// Web push. A browser registers its PushSubscription (as JSON) as the device's
// push token. The web-push library encrypts the payload for that browser and
// signs the request with the server's VAPID key; the request itself is an
// ordinary HTTPS POST to the push service the browser named.
//
// The page's service worker receives `{ "reminder_id": 12, "title": "..." }`
// and shows it; a track's nudge is `{ "track_id": 3, "title": "...", "url": "/tracks/3" }`,
// with its cue as "body" when it has one.

const TIMEOUT_MS = 10_000;

function subscription(pushToken: string): PushSubscription | null {
  try {
    const parsed = JSON.parse(pushToken) as PushSubscription;
    if (typeof parsed?.endpoint !== "string" || !/^https?:\/\//.test(parsed.endpoint)) return null;
    if (typeof parsed.keys?.p256dh !== "string" || typeof parsed.keys?.auth !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export const webPush: Channel = {
  configured: () => config().push.web !== null,

  async send(pushToken: string, message: PushMessage): Promise<Delivery> {
    const keys = config().push.web;
    if (!keys) return "failed";
    const target = subscription(pushToken);
    if (!target) return "gone"; // not a subscription at all: nothing will ever reach it

    const details = generateRequestDetails(target, JSON.stringify(message), {
      vapidDetails: { subject: keys.subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
      // A reminder that could not be delivered within the hour is old news; the next nudge replaces it.
      TTL: 3600,
      urgency: "high",
    });

    const response = await fetch(details.endpoint, {
      method: details.method,
      headers: details.headers as Record<string, string>,
      body: details.body ? new Uint8Array(details.body as Buffer) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) return "sent";
    // The push service says this subscription has expired or been removed.
    if (response.status === 404 || response.status === 410) return "gone";
    return "failed";
  },
};
