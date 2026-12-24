import type { Status } from "@second-self/shared";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Alert, Platform, Switch, View } from "react-native";
import { api, signOut } from "../lib/api";
import { backupLine } from "../lib/backup";
import { duration } from "../lib/dates";
import { importPath } from "../lib/importedEntry";
import { cancelLocalReminders, syncLocalReminders } from "../lib/localReminders";
import { clearThisDevice, disablePush, enablePush, exportEverything, pushAvailable, pushEnabled, pushLabel } from "../lib/thisDevice";
import { flush, remove } from "../lib/outbox";
import { useOutbox } from "../lib/outbox/useOutbox";
import { useSession } from "../session";
import { AccountSecurity } from "./AccountSecurity";
import { LookPicker } from "./LookPicker";
import { ReminderSettings } from "./ReminderSettings";
import { useTheme } from "../theme";
import { confirm } from "../ui/confirm";
import { Button, LinkText } from "../ui/controls";
import { Screen, ScreenTitle, Section, useWide } from "../ui/Shell";
import { T } from "../ui/Text";

const JOBS: [keyof Status["models"], string, string][] = [
  ["speech_to_text", "Speech to text", "Voice and film can't be transcribed until one is set."],
  ["vision", "Reading handwriting", "Photographed pages can't be read until one is set."],
  ["llm", "Splitting into moments, finding people and plans", ""], // said by withoutMainModel
  ["embedding", "Search by meaning", "Search matches words only."],
];

/** Passes given a language model of their own, shown under the main one. */
const PASSES: [keyof NonNullable<Status["llm_by_pass"]>, string, string][] = [
  ["segment", "Splitting into moments", "Moments are split by simple rules."],
  ["extract", "Finding people and plans", "Nothing is read out of entries, so nothing is suggested."],
  ["resolve", "Matching names to people you know", "Unclear names are asked about in the inbox."],
  ["summary", "Writing summary sheets", "Sheets are not kept up to date."],
  ["propose", "Marking done what you say you did", "Nothing is marked done from what you write."],
];

/**
 * What having no main language model means, said only of the passes that have
 * no model of their own either (with none listed, they all follow the main one).
 */
function withoutMainModel(status: Status): string {
  const own = status.llm_by_pass ?? {};
  const without = PASSES.filter(([key]) => !own[key]);
  if (without.length === 0) return "Every pass below has its own.";
  return without.map(([, , missing]) => missing).join(" ");
}

export function Settings() {
  const session = useSession();
  const router = useRouter();
  const wide = useWide();
  const { colors } = useTheme();
  const [status, setStatus] = useState<Status | null>(null);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [push, setPush] = useState(false);
  const [pushNote, setPushNote] = useState<string | null>(null);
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

  async function switchPush(on: boolean) {
    setNotice(null);
    setPushNote(null);
    try {
      if (on) {
        const result = await enablePush();
        setPush(result === "enabled");
        if (result === "denied") setPushNote(`Notifications are turned off for Second Self. Allow them in ${Platform.OS === "web" ? "this browser's site settings" : "the Settings app"}, then try again.`);
        if (result === "unavailable") setPushNote(Platform.OS === "web" ? "This browser can't show notifications from Second Self here." : "This device can't receive notifications.");
        if (result === "no_key") setPushNote("The journal's server isn't set up to send notifications to browsers yet.");
      } else {
        const result = await disablePush();
        setPush(false);
        if (result === "system") setPushNote("The app will stop scheduling reminders on this phone, but the journal couldn't be reached to stop its own. To be sure, turn notifications off for Second Self in the Settings app.");
      }
      void syncLocalReminders();
    } catch {
      setNotice(`This ${Platform.OS === "web" ? "browser" : "phone"} couldn't be registered. Check your connection and try again.`);
    }
  }

  async function leave() {
    const confirmed = await signOut([cancelLocalReminders, clearThisDevice]);
    await session.refresh();
    if (confirmed) return;
    // An alert, because this screen is gone once you are signed out.
    if (Platform.OS === "web") window.alert("You're signed out in this browser, but the server couldn't be told. Open Second Self here when you're back online to finish signing out.");
    else Alert.alert("You're signed out on this phone", "The server couldn't be told. When you're back online, sign in and end this phone's old session in Settings.");
  }

  return (
    <Screen>
      {!wide && <LinkText variant="small" soft label="Back to capture" onPress={() => router.navigate("/")} style={{ alignSelf: "flex-start", marginBottom: 24 }} />}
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
                  <T weight="semibold" color={colors.alert}>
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

      <Section title="Look">
        <T variant="small" soft style={{ marginBottom: 16 }}>
          How Second Self looks on this {Platform.OS === "web" ? "browser" : "phone"}. Your other devices keep their own.
        </T>
        <LookPicker />
      </Section>

      <Section title="Your journal">
        {status ? (
          <Facts>
            <Fact name="Entries" value={String(status.counts.entries)} />
            <Fact name="Moments" value={String(status.counts.moments)} />
            {status.counts.people != null && <Fact name="People" value={String(status.counts.people)} />}
            {status.counts.interests != null && <Fact name="Interests" value={String(status.counts.interests)} />}
            {status.counts.open_tasks != null && <Fact name="Open tasks" value={String(status.counts.open_tasks)} />}
            {status.counts.waiting > 0 && <Fact name="Being read" value={String(status.counts.waiting)} />}
            {status.counts.failed > 0 && <Fact name="Need another try" value={String(status.counts.failed)} />}
            {status.counts.archived > 0 && <Fact name="Archived" value={String(status.counts.archived)} />}
            <Fact name="Files kept in" value={status.storage === "local" ? "This server's disk" : "Object storage"} />
            {backupLine(status.backup) && <Fact name="Backups" value={backupLine(status.backup)!} />}
          </Facts>
        ) : (
          <T soft>{session.offline ? "No connection." : ""}</T>
        )}
        <Button label={exporting ? "Exporting" : "Export everything"} disabled={exporting} onPress={() => void runExport()} style={{ marginTop: 20 }} />
        <T variant="small" soft style={{ marginTop: 10 }}>
          One zip with every original file, every version of every transcript, and the records built from them.
        </T>
        <Button quiet label="Import an old journal" onPress={() => router.push(importPath() as Href)} style={{ marginTop: 20 }} />
        <T variant="small" soft style={{ marginTop: 10 }}>
          Bring in an export from Day One or Apple Journal. It's free, and no AI reads it unless you ask.
        </T>
      </Section>

      {status && (
        <Section title="Models in use">
          <Facts>
            {JOBS.map(([key, name, missing]) => {
              const choice = status.models[key];
              return <Fact key={key} name={name} value={choice ? `${choice.model} (${choice.provider})` : `None. ${key === "llm" ? withoutMainModel(status) : missing}`} />;
            })}
            {PASSES.filter(([key]) => status.llm_by_pass && key in status.llm_by_pass).map(([key, name, missing]) => {
              const choice = status.llm_by_pass![key];
              return <Fact key={key} name={name} value={choice ? `${choice.model} (${choice.provider})` : `None. ${missing}`} />;
            })}
            <Fact name="Spent so far" value={`$${status.spend_usd.toFixed(2)}, where the model's price is known`} />
            {status.spend_month_usd !== undefined && (
              <Fact
                name="This month"
                value={`$${status.spend_month_usd.toFixed(2)} ${status.monthly_limit_usd ? `of a $${status.monthly_limit_usd.toFixed(2)} budget` : "with no budget set"}`}
              />
            )}
            <Fact name="Rulebooks" value={status.rulebooks.map((rulebook) => `${rulebook.pass} v${rulebook.version}`).join(", ")} />
          </Facts>
        </Section>
      )}

      {pushAvailable && (
        <Section title="Notifications">
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
            <T style={{ flex: 1 }}>{pushLabel}</T>
            <Switch accessibilityLabel={pushLabel} value={push} onValueChange={(on) => void switchPush(on)} trackColor={{ true: colors.ink, false: colors.line }} />
          </View>
          <T variant="small" soft style={{ marginTop: 10 }}>
            Reminders you have accepted or set yourself are the only thing that notifies you.
          </T>
          {pushNote && (
            <T variant="small" testID="push-note" style={{ marginTop: 8 }}>
              {pushNote}
            </T>
          )}
        </Section>
      )}

      <ReminderSettings />

      <Section title="Account">
        <Facts>
          <Fact name="Signed in as" value={session.email ?? "This device (offline)"} />
          {session.recoveryCodesLeft != null && <Fact name="Recovery codes left" value={String(session.recoveryCodesLeft)} />}
        </Facts>
        <Button quiet label="Sign out" onPress={() => void leave()} style={{ marginTop: 20 }} />
      </Section>

      {!session.offline && <AccountSecurity />}

      {notice && (
        <T variant="small" weight="semibold" color={colors.alert} accessibilityRole="alert">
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
