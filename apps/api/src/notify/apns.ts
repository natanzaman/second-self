import { createSign } from "node:crypto";
import http2 from "node:http2";
import { config } from "../config";
import type { Channel, Delivery, PushMessage } from "./index";

// Apple Push Notification service, for the iPhone app's device token.
//
// Token-based authentication: each request carries a short-lived JWT signed
// with the team's .p8 key (ES256). Apple asks that a token be reused for a
// while, not minted per request, so one is kept for most of an hour.
//
// The phone receives `{ "aps": { "alert": "<title>", "sound": "default" }, "body": { "reminder_id": 12 } }`,
// or for a track's nudge `..., "body": { "track_id": 3, "url": "/tracks/3" }`,
// its alert being `{ "title": "<title>", "body": "<cue>" }` when the track has a cue.

const TIMEOUT_MS = 10_000;
const TOKEN_LIFETIME_MS = 50 * 60 * 1000;

let cached: { for: string; token: string; made: number } | null = null;

const base64url = (value: string | Buffer): string => Buffer.from(value).toString("base64url");

export function providerToken(now = Date.now()): string {
  const settings = config().push.ios!;
  const identity = `${settings.teamId}:${settings.keyId}`;
  if (cached && cached.for === identity && now - cached.made < TOKEN_LIFETIME_MS) return cached.token;

  const unsigned = `${base64url(JSON.stringify({ alg: "ES256", kid: settings.keyId }))}.${base64url(JSON.stringify({ iss: settings.teamId, iat: Math.floor(now / 1000) }))}`;
  const signature = createSign("SHA256").update(unsigned).sign({ key: settings.key, dsaEncoding: "ieee-p1363" });
  cached = { for: identity, token: `${unsigned}.${base64url(signature)}`, made: now };
  return cached.token;
}

/** Tests change the key between cases. */
export function forgetProviderToken(): void {
  cached = null;
}

export const apns: Channel = {
  configured: () => config().push.ios !== null,

  send(pushToken: string, message: PushMessage): Promise<Delivery> {
    const settings = config().push.ios;
    if (!settings) return Promise.resolve("failed");
    // A device token is hexadecimal. Anything else was never one.
    if (!/^[0-9a-fA-F]{16,}$/.test(pushToken)) return Promise.resolve("gone");

    return new Promise<Delivery>((resolve) => {
      const session = http2.connect(settings.host);
      let settled = false;
      const finish = (outcome: Delivery) => {
        if (settled) return;
        settled = true;
        session.close();
        resolve(outcome);
      };
      session.on("error", () => finish("failed"));

      const request = session.request({
        ":method": "POST",
        ":path": `/3/device/${pushToken}`,
        authorization: `bearer ${providerToken()}`,
        "apns-topic": settings.bundleId,
        "apns-push-type": "alert",
        "apns-priority": "10",
        // Apple stops trying after an hour; the next nudge replaces it.
        "apns-expiration": String(Math.floor(Date.now() / 1000) + 3600),
        "content-type": "application/json",
      });
      let status = 0;
      let body = "";
      request.setEncoding("utf8");
      request.on("response", (headers) => {
        status = Number(headers[":status"]);
      });
      request.on("data", (chunk: string) => {
        body += chunk;
      });
      request.on("end", () => {
        if (status === 200) return finish("sent");
        let reason = "";
        try {
          reason = (JSON.parse(body || "{}") as { reason?: string }).reason ?? "";
        } catch {
          // no reason given
        }
        // The app was removed from this phone, or the token was never valid for it.
        finish(status === 410 || reason === "Unregistered" || reason === "BadDeviceToken" ? "gone" : "failed");
      });
      request.on("error", () => finish("failed"));
      request.setTimeout(TIMEOUT_MS, () => {
        request.close();
        finish("failed");
      });
      const { title, body: text, ...ids } = { body: undefined, ...message };
      // Under "body": for a push, expo-notifications gives the app only userInfo["body"] as the notification's data.
      request.end(JSON.stringify({ aps: { alert: text ? { title, body: text } : title, sound: "default" }, body: ids }));
    });
  },
};
