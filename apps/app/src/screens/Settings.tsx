import type { Status } from "@second-self/shared";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Switch, View } from "react-native";
import { api, signOut } from "../lib/api";
import { duration } from "../lib/dates";
import { enablePush, exportEverything, pushAvailable, pushEnabled } from "../lib/thisDevice";
import { flush, remove } from "../lib/outbox";
import { useOutbox } from "../lib/outbox/useOutbox";
import { useSession } from "../session";
import { useTheme } from "../theme";
import { confirm } from "../ui/confirm";
import { Button, LinkText } from "../ui/controls";
import { Screen, ScreenTitle, Section } from "../ui/Shell";
import { T } from "../ui/Text";

const JOBS: [keyof Status["models"], string, string][] = [
  ["speech_to_text", "Speech to text", "Voice and film can't be transcribed until one is set."],
  ["vision", "Reading handwriting", "Photographed pages can't be read until one is set."],
  ["llm", "Splitting into moments", "Simple rules are used instead."],
  ["embedding", "Search by meaning", "Search matches words only."],
];

export function Settings() {
  const session = useSession();
  const { colors } = useTheme();
  const [status, setStatus] = useState<Status | null>(null);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [push, setPush] = useState(false);
  const outbox = useOutbox().filter((item) => item.state !== "recording");

  useFocusEffect(
    useCallback(() => {
      void api<Status>("/api/status")
        .then(setStatus)
        .catch(() => undefined);
    }, []),
  );

  useEffect(() => {
    if (pushAvailable) void pushEnabled().then(setPush);
  }, []);

  async function runExport() {
    setExporting(true);
    setNotice(null);
    try {
      await exportEverything();
    } catch {
      setNotice("The export couldn't be made. Check your connection and try again.");
    } finally {
      setExporting(false);
    }
  }

  async function turnOnPush() {
    setNotice(null);
    try {
      const result = await enablePush();
      setPush(result === "enabled");
      if (result === "denied") setNotice("Notifications are turned off for Second Self. Allow them in the Settings app, then try again.");
      if (result === "unavailable") setNotice("This device can't receive notifications.");
    } catch {
      setNotice("This phone couldn't be registered. Check your connection and try again.");
    }
  }

  async function leave() {
    await signOut();
    await session.refresh();
  }

  return (
    <Screen>
      <ScreenTitle>Settings</ScreenTitle>

      {outbox.length > 0 && (
        <Section title="Waiting on this device">
          <T variant="small" soft style={{ marginBottom: 14 }}>
            Captured here but not yet in the journal. Don't remove the app or clear its data until these are sent.
          </T>
          {outbox.map((item) => (
            <View key={item.id} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 16, paddingVertical: 6 }}>
              <T style={{ flex: 1 }}>
                {new Date(item.createdAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
                {item.inputs[0]?.durationMs ? `, ${duration(item.inputs[0].durationMs)}` : ""}
                {item.state === "failed" && (
                  <T weight="semibold" color={colors.record}>
                    {" "}
                    {item.error}
                  </T>
                )}
              </T>
              {item.state === "failed" && (
                <LinkText label="Discard" onPress={() => void discard(item.id)} />
              )}
            </View>
          ))}
          <Button quiet label="Send now" onPress={() => void flush({ includeFailed: true })} style={{ marginTop: 12 }} />
        </Section>
      )}

      <Section title="Your journal">
        {status ? (
          <Facts>
            <Fact name="Entries" value={String(status.counts.entries)} />
            <Fact name="Moments" value={String(status.counts.moments)} />
            {status.counts.waiting > 0 && <Fact name="Being read" value={String(status.counts.waiting)} />}
            {status.counts.failed > 0 && <Fact name="Need another try" value={String(status.counts.failed)} />}
            {status.counts.archived > 0 && <Fact name="Archived" value={String(status.counts.archived)} />}
            <Fact name="Files kept in" value={status.storage === "local" ? "This server's disk" : "Object storage"} />
          </Facts>
        ) : (
          <T soft>{session.offline ? "No connection." : ""}</T>
        )}
        <Button label={exporting ? "Exporting" : "Export everything"} disabled={exporting} onPress={() => void runExport()} style={{ marginTop: 20 }} />
        <T variant="small" soft style={{ marginTop: 10 }}>
          One zip with every original file, every version of every transcript, and the records built from them.
        </T>
      </Section>

      {status && (
        <Section title="Models in use">
          <Facts>
            {JOBS.map(([key, name, missing]) => {
              const choice = status.models[key];
              return <Fact key={key} name={name} value={choice ? `${choice.model} (${choice.provider})` : `None. ${missing}`} />;
            })}
            <Fact name="Spent so far" value={`$${status.spend_usd.toFixed(2)}, where the model's price is known`} />
            <Fact name="Rulebooks" value={status.rulebooks.map((rulebook) => `${rulebook.pass} v${rulebook.version}`).join(", ")} />
          </Facts>
        </Section>
      )}

      {pushAvailable && (
        <Section title="Notifications">
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
            <T style={{ flex: 1 }}>Allow notifications on this phone</T>
            <Switch accessibilityLabel="Allow notifications on this phone" value={push} disabled={push} onValueChange={(on) => {
                if (on) void turnOnPush();
              }} trackColor={{ true: colors.ink, false: colors.line }} />
          </View>
          <T variant="small" soft style={{ marginTop: 10 }}>
            Nothing is sent yet. This registers the phone so reminders you approve can reach it later.
          </T>
        </Section>
      )}

      <Section title="Account">
        <Facts>
          <Fact name="Signed in as" value={session.email ?? "This device (offline)"} />
          {session.recoveryCodesLeft != null && <Fact name="Recovery codes left" value={String(session.recoveryCodesLeft)} />}
        </Facts>
        <Button quiet label="Sign out" onPress={() => void leave()} style={{ marginTop: 20 }} />
      </Section>

      {notice && (
        <T variant="small" weight="semibold" color={colors.record} accessibilityRole="alert">
          {notice}
        </T>
      )}
    </Screen>
  );
}

async function discard(id: string) {
  if (await confirm("Discard this capture? It has not been saved anywhere else.", "Discard")) await remove(id);
}

function Facts({ children }: { children: ReactNode }) {
  return <View style={{ gap: 10 }}>{children}</View>;
}

function Fact({ name, value }: { name: string; value: string }) {
  return (
    <View testID="fact" style={{ flexDirection: "row", gap: 20 }}>
      <T soft style={{ width: 150 }}>
        {name}
      </T>
      <T weight="medium" style={{ flex: 1 }}>
        {value}
      </T>
    </View>
  );
}
