import type { PushSettings } from "@second-self/shared";
import { config } from "../config";
import { db } from "../db";
import { apns } from "./apns";
import { webPush } from "./web-push";

// Notifications go out through one small interface with a channel per kind of
// device: web push for browsers, Apple's push service for the iPhone.
//
// A notification carries the reminder's id and its title, and nothing else; a
// track's nudge carries the track's id, its title, its cue (as the body) when it
// has one, and the page to open. These are the owner's own words for the
// reminder or the track; no other journal text ever leaves the server this way.

export type PushMessage = { reminder_id: number; title: string } | { track_id: number; title: string; body?: string; url: string };

/** sent: the push service took it. gone: this device is no longer registered there. failed: try again another time. */
export type Delivery = "sent" | "gone" | "failed";

export interface Channel {
  /** False when the server has no credentials for this channel. */
  configured(): boolean;
  send(pushToken: string, message: PushMessage): Promise<Delivery>;
}

export interface NotifyReport {
  sent: number;
  /** Devices the push service said no longer exist; they are forgotten. */
  gone: number;
  failed: number;
  /** Devices whose channel is not configured. */
  skipped: number;
}

const real: Record<string, Channel> = { web: webPush, ios: apns };
let channels: Record<string, Channel> = real;

/** Tests swap in their own channels. */
export function setChannels(custom: Record<string, Channel> | null): void {
  channels = custom ?? real;
}

export function pushSettings(): PushSettings {
  return { web_public_key: config().push.web?.publicKey ?? null, ios: config().push.ios !== null };
}

/** Sends one message to every registered device. Never throws: a reminder is due whether or not a push gets through. */
export async function notify(message: PushMessage): Promise<NotifyReport> {
  const report: NotifyReport = { sent: 0, gone: 0, failed: 0, skipped: 0 };
  const devices = await db().selectFrom("devices").select(["id", "platform", "push_token"]).orderBy("id").execute();

  for (const device of devices) {
    const channel = channels[device.platform];
    if (!channel || !channel.configured()) {
      report.skipped += 1;
      continue;
    }
    let outcome: Delivery;
    try {
      outcome = await channel.send(device.push_token, message);
    } catch {
      outcome = "failed";
    }
    report[outcome] += 1;
    if (outcome === "gone") await db().deleteFrom("devices").where("id", "=", device.id).execute();
  }
  return report;
}
