import type { Entry } from "@second-self/shared";
import { useIsFocused, useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { followClock, importDate } from "../lib/captureDate";
import { clockTime, dayAndMonth, duration, relativeDay, today, toISODate, weekday } from "../lib/dates";
import { importPath } from "../lib/importedEntry";
import { enqueue, flush, newId, onEntrySaved, remove, type OutboxItem } from "../lib/outbox";
import { useOutbox } from "../lib/outbox/useOutbox";
import { importSources, kindOf, pickImport, type PickedFile } from "../lib/pick";
import { useForeground } from "../lib/useForeground";
import { useSession } from "../session";
import { displayType, size, useTheme } from "../theme";
import { confirm } from "../ui/confirm";
import { LinkText, Notice } from "../ui/controls";
import { DateField } from "../ui/DateField";
import { Screen, useWide } from "../ui/Shell";
import { T } from "../ui/Text";
import { FilmPanel } from "./capture/FilmPanel";
import { PagePanel } from "./capture/PagePanel";
import { TalkPanel } from "./capture/TalkPanel";
import { WritePanel } from "./capture/WritePanel";
import { EntryChangesSheet, useEntryChanges } from "./tracks/EntryChanges";

type Way = "talk" | "write" | "page" | "film";

const WAYS: { id: Way; name: string }[] = [
  { id: "talk", name: "Talk" },
  { id: "write", name: "Write" },
  { id: "page", name: "Page" },
  { id: "film", name: "Film" },
];

export const KIND_NAMES: Record<string, string> = { text: "Written", voice: "Voice", photo: "Page", video: "Film" };

export function Capture() {
  const session = useSession();
  const router = useRouter();
  const theme = useTheme();
  const { colors } = theme;
  const wide = useWide();
  const focused = useIsFocused();
  const params = useLocalSearchParams<{ way?: string }>();

  const [way, setWay] = useState<Way>(() => WAYS.find((option) => option.id === params.way)?.id ?? "talk");
  const [date, setDate] = useState(today());
  // True while the date is one the owner chose. Today is not a choice: it follows the clock.
  const datePicked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<Entry[]>([]);
  // When an entry made here finishes processing and it ticked or closed something, or asks, it says so.
  const watched = useEntryChanges(saved.map((entry) => entry.id));
  const outbox = useOutbox().filter((item) => item.state !== "recording" && !item.entryId);

  useEffect(() => onEntrySaved((entry, item) => void (!item.entryId && setSaved((list) => [entry, ...list].slice(0, 5)))), []);

  // This tab stays open overnight: coming back to it shows the new day. A capture in progress keeps its date.
  const syncDate = useCallback(() => {
    if (!busy) setDate((current) => followClock(current, datePicked.current, today()));
  }, [busy]);
  useForeground(syncDate);
  useEffect(() => {
    if (focused) syncDate();
  }, [focused, syncDate]);

  function pickDate(next: string) {
    datePicked.current = next !== today();
    setDate(next);
  }

  const onBusy = useCallback((next: boolean) => setBusy(next), []);
  const onProblem = useCallback((text: string | null) => setProblem(text), []);

  // Imported files are dated by the file itself unless you have picked a date.
  async function importFiles(files: PickedFile[]) {
    setProblem(null);
    for (const file of files) {
      const modified = new Date(file.lastModified ?? Date.now());
      const base = { id: newId(), origin: "imported" as const, occurredOn: importDate(date, datePicked.current, toISODate(modified)), occurredAt: modified.toISOString() };
      const kind = kindOf(file);

      if (kind === "text") {
        const body = (await file.text()).trim();
        if (body) await enqueue({ ...base, kind: "text" }, [{ kind: "text", text: body }]);
      } else if (kind) {
        const entryKind = kind === "audio" ? "voice" : kind === "image" ? "photo" : "video";
        await enqueue({ ...base, kind: entryKind }, [{ kind, mime: file.mime, name: file.name, blob: file.blob, uri: file.uri, durationMs: file.durationMs }]);
      } else {
        setProblem(`"${file.name}" isn't a recording, video, photo or text file, so it wasn't imported.`);
      }
    }
  }

  async function importFrom(source: "files" | "photos") {
    try {
      await importFiles(await pickImport(source));
    } catch {
      setProblem("Couldn't import everything you chose. Check what was saved below, then try the rest again.");
    }
  }

  const ways = (
    <View accessibilityRole="tablist" accessibilityLabel="Ways to add an entry" style={{ flexDirection: "row", justifyContent: "center", gap: 4 }}>
      {WAYS.map((option) => {
        const selected = way === option.id;
        const disabled = busy && !selected;
        return (
          <Pressable
            key={option.id}
            accessibilityRole="tab"
            accessibilityLabel={option.name}
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={() => {
              setWay(option.id);
              setProblem(null);
            }}
            style={{ paddingTop: 9, paddingBottom: 8, paddingHorizontal: 15, borderBottomWidth: 3, borderColor: selected ? colors.ink : "transparent", opacity: disabled ? 0.4 : 1 }}
          >
            <T variant="lead" weight="medium" color={selected ? colors.ink : colors.inkSoft}>
              {option.name}
            </T>
          </Pressable>
        );
      })}
    </View>
  );

  const panel = { date, ways, onBusy, onProblem, active: focused };

  return (
    <Screen>
      {/* A wide screen has Settings in its rail; a phone reaches it from here. The line keeps its place while recording, so nothing jumps. */}
      {!wide && (
        <View style={{ flexDirection: "row", justifyContent: "flex-end", marginBottom: 6, opacity: busy ? 0 : 1, pointerEvents: busy ? "none" : "auto" }}>
          <LinkText variant="small" label="Settings" onPress={() => router.navigate("/settings")} />
        </View>
      )}
      <DateField value={date} onChange={pickDate} disabled={busy} label="Change the date this entry is about">
        <T variant="lead" weight="medium" soft>
          {relativeDay(date) ? `${relativeDay(date)}, ${weekday(date)}` : weekday(date)}
        </T>
        <T testID="capture-date" style={[displayType(theme, { fontSize: size.display, lineHeight: size.display + 2, letterSpacing: -1.3 }), { marginTop: 2 }]}>{dayAndMonth(date)}</T>
      </DateField>
      {date !== today() && (
        <T variant="small" soft style={{ marginTop: 8 }}>
          This entry will be filed under this date. <LinkText variant="small" label="Back to today" onPress={() => pickDate(today())} />
        </T>
      )}

      {session.offline && (
        <Notice style={{ marginTop: 16 }}>
          <T variant="small">No connection. What you capture stays on this device and is sent when you're back.</T>
        </Notice>
      )}

      {way === "talk" && <TalkPanel {...panel} />}
      {way === "write" && <WritePanel {...panel} />}
      {way === "page" && <PagePanel {...panel} />}
      {way === "film" && <FilmPanel {...panel} />}

      <View style={{ alignItems: "center", gap: 12 }}>
        {problem && (
          <Notice problem>
            <T variant="small">{problem}</T>
          </Notice>
        )}
        {!busy && importSources.map((source) => <LinkText key={source.id} variant="small" label={source.label} onPress={() => void importFrom(source.id)} />)}
        {!busy && <LinkText variant="small" soft label="Import a Day One or Apple Journal export" onPress={() => router.push(importPath() as Href)} />}
      </View>

      {(outbox.length > 0 || saved.length > 0) && (
        <View accessibilityLabel="Just captured" style={{ marginTop: 16 }}>
          {outbox.map((item, index) => (
            <Waiting key={item.id} item={item} first={index === 0} />
          ))}
          {saved.map((entry, index) => (
            <View key={entry.id} testID="receipt" style={[receipt, { borderColor: colors.line, borderStyle: index === 0 && outbox.length === 0 ? "solid" : "dashed" }]}>
              <T weight="semibold" color={colors.ok}>
                Saved
              </T>
              <T soft style={{ flex: 1 }}>
                {KIND_NAMES[entry.kind]}
                {entry.occurred_on !== today() ? `, filed under ${dayAndMonth(entry.occurred_on)}` : ` at ${clockTime(entry.uploaded_at)}`}
              </T>
              <LinkText label="Open" accessibilityLabel={`Open the ${KIND_NAMES[entry.kind].toLowerCase()} entry`} onPress={() => router.navigate(`/entries/${entry.id}`)} />
            </View>
          ))}
        </View>
      )}
      {watched.shown && <EntryChangesSheet key={watched.shown.entryId} entryId={watched.shown.entryId} changes={watched.shown.changes} onChange={watched.setChanges} onClose={watched.dismiss} />}
    </Screen>
  );
}

async function discard(id: string) {
  if (await confirm("Discard this capture? It has not been saved anywhere else.", "Discard")) await remove(id);
}

const receipt = { flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: 10, paddingVertical: 11, borderTopWidth: 1 } as const;

function Waiting({ item, first }: { item: OutboxItem; first: boolean }) {
  const { colors } = useTheme();
  const length = item.inputs[0]?.durationMs;
  return (
    <View testID="receipt" style={[receipt, { borderColor: colors.line, borderStyle: first ? "solid" : "dashed" }]}>
      <T weight="bold">{item.state === "sending" ? "Sending" : item.state === "failed" ? "Not saved" : "On this device"}</T>
      <T soft style={{ flex: 1, minWidth: 160 }}>
        {KIND_NAMES[item.kind]}
        {length ? `, ${duration(length)}` : ""}
        {item.state === "waiting" && ". It will be sent when the journal can be reached."}
        {item.state === "failed" && `. ${item.error ?? ""}`}
      </T>
      {item.state !== "sending" && (
        <View style={{ flexDirection: "row", gap: 12 }}>
          <LinkText label="Send now" onPress={() => void flush({ includeFailed: true })} />
          {item.state === "failed" && (
            <LinkText label="Discard" onPress={() => void discard(item.id)} />
          )}
        </View>
      )}
      {item.state === "sending" && item.progress != null && (
        <View style={{ width: "100%", height: 3, backgroundColor: colors.line, borderRadius: 3, overflow: "hidden" }}>
          <View style={{ width: `${Math.round(item.progress * 100)}%`, height: "100%", backgroundColor: colors.ink }} />
        </View>
      )}
    </View>
  );
}
