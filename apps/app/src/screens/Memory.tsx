import type {
  CoreMemory,
  CoreMemoryDetail,
  Evidence,
  LevelChange,
  MemoryKind,
  SettableLevel,
  UpdateMemoryRequest,
} from "@second-self/shared";
import { MEMORY_KIND_NAMES, MEMORY_LEVEL_NAMES } from "@second-self/shared/values";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { api, ApiError, OfflineError } from "../lib/api";
import { dayAndMonth, weekday } from "../lib/dates";
import { displayType, size, useTheme } from "../theme";
import { confirm } from "../ui/confirm";
import { Button, Choices, Field, LinkText, Notice, Row } from "../ui/controls";
import { Screen, Section, useGo } from "../ui/Shell";
import { T } from "../ui/Text";
import { supportText } from "./Memories";
import { MEMORY_KIND_CHOICES } from "./Remember";
import { failureText } from "./SuggestionBlock";

const LEVEL_CHOICES: { value: `${SettableLevel}`; label: string }[] = [
  { value: "4", label: "Defining" },
  { value: "3", label: "Active" },
  { value: "2", label: "Background" },
];

/** What each level means, from the spec, in a line. */
const LEVEL_MEANINGS: Record<SettableLevel, string> = {
  4: "Defining: part of who you are.",
  3: "Active: live right now.",
  2: "Background: true, but quiet.",
};

/** "29 Nov", with the year only when it is not this one. */
function shortDate(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

/**
 * One core memory: the sentence you kept, its level and why, and every passage
 * it stands on, each opening the entry at that moment. It shows what was said
 * and what you wrote. It does not interpret either.
 */
export function Memory() {
  const go = useGo();
  const theme = useTheme();
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number(params.id);
  const [detail, setDetail] = useState<CoreMemoryDetail | null>(null);
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setDetail(await api<CoreMemoryDetail>(`/api/memories/${id}`));
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof ApiError && error.status === 404 ? "This core memory doesn't exist." : error instanceof OfflineError ? "No connection. This core memory will load when you're back online." : "This core memory couldn't be loaded.");
    }
  }, [id]);

  // A half-typed edit survives a visit to an entry and back: only the memory is read again.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // Changes go to the journal one at a time, each after the last has answered,
  // so what the screen shows is always what the journal last stored (three quick
  // taps on the level cannot land out of order).
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  /** Makes one change and shows the memory as the journal now has it. */
  function change(path: string, method: "PATCH" | "DELETE", body?: unknown): Promise<boolean> {
    const next = queue.current.then(async () => {
      try {
        setDetail(await api<CoreMemoryDetail>(path, { method, body }));
        setProblem(null);
        return true;
      } catch (error) {
        setProblem(failureText(error));
        return false;
      }
    });
    queue.current = next;
    return next;
  }
  const update = (body: UpdateMemoryRequest) => change(`/api/memories/${id}`, "PATCH", body);

  const back = <LinkText variant="small" soft label="Back to core memories" onPress={() => go("/memories")} style={{ alignSelf: "flex-start", marginBottom: 24 }} />;

  if (!detail) {
    return (
      <Screen>
        {back}
        {problem && (
          <Notice>
            <T>{problem}</T>
          </Notice>
        )}
      </Screen>
    );
  }

  const { memory, evidence, level_changes } = detail;
  const archived = memory.life_cycle === "archived";
  // Any level can be changed while it stands; one below Background (a goal kept before levels were set by hand) shows none chosen.
  const chosen = memory.level === 4 || memory.level === 3 || memory.level === 2 ? (`${memory.level}` as const) : "none";

  return (
    <Screen>
      {back}

      <T variant="lead" soft>
        {MEMORY_KIND_NAMES[memory.kind]}
      </T>
      <T accessibilityRole="header" testID="memory-title" style={[displayType(theme, { fontSize: size.h1, lineHeight: 38, letterSpacing: -0.64 }), { marginTop: 2 }]}>
        {memory.statement}
      </T>
      <T variant="small" soft testID="memory-level" style={{ marginTop: 8 }}>
        {memory.level_name}. {memory.level_reason ? `${memory.level_reason}.` : ""} {supportText(memory)}
      </T>
      {memory.origin.by === "goal" && (
        <T variant="small" soft style={{ marginTop: 2 }}>
          Kept when you accepted it as a goal in the inbox.
        </T>
      )}

      {archived && (
        <Notice style={{ marginTop: 16 }}>
          <T>
            This core memory is archived. It is kept with every passage, but left out of the list.{" "}
            <LinkText label="Bring it back" onPress={() => void update({ archived: false })} />
          </T>
        </Notice>
      )}
      {problem && (
        <Notice problem style={{ marginTop: 16 }}>
          <T>{problem}</T>
        </Notice>
      )}

      {editing ? (
        <View style={{ marginTop: 20, marginBottom: 28 }}>
          <EditMemory memory={memory} onCancel={() => setEditing(false)} onSave={async (body) => void ((await update(body)) && setEditing(false))} />
        </View>
      ) : (
        <Row style={{ marginTop: 14, marginBottom: 28 }}>
          <LinkText variant="small" label="Edit" onPress={() => setEditing(true)} />
          {!archived && (
            <LinkText
              variant="small"
              label="Archive"
              onPress={async () => {
                if (await confirm("Archive this core memory? It is kept with every passage and can be brought back, but it leaves the list.", "Archive")) await update({ archived: true });
              }}
            />
          )}
        </Row>
      )}

      {!archived && (
        <Section title="Level">
          <View style={{ marginLeft: -10 }}>
            <Choices<`${SettableLevel}` | "none"> label="Level" options={LEVEL_CHOICES} value={chosen} onChange={(level) => level !== "none" && void update({ level: Number(level) as SettableLevel })} />
          </View>
          <T variant="small" soft testID="level-meaning" style={{ marginTop: 6 }}>
            {chosen === "none" ? "Passing: mentioned once or twice. Choose a level to keep it." : LEVEL_MEANINGS[memory.level as SettableLevel]}
          </T>
        </Section>
      )}

      <Section title="What it stands on">
        {evidence.length === 0 && <T soft>No passage behind this one.</T>}
        {evidence.map((row, index) => (
          <Passage
            key={row.id}
            evidence={row}
            first={index === 0}
            removable={evidence.length > 1}
            onNote={(note) => change(`/api/memories/${id}/evidence/${row.id}`, "PATCH", { note })}
            onRemove={async () => {
              if (await confirm("Remove this passage from the core memory? The entry itself is not changed.", "Remove")) await change(`/api/memories/${id}/evidence/${row.id}`, "DELETE");
            }}
          />
        ))}
        <T variant="small" soft style={{ marginTop: 12 }}>
          To add a passage, open any entry, choose Remember this, then Add to one you already have.
        </T>
      </Section>

      {level_changes.length > 0 && (
        <Section title="Level changes">
          <View style={{ gap: 6 }}>
            {level_changes.map((row) => (
              <LevelChangeLine key={row.id} change={row} />
            ))}
          </View>
        </Section>
      )}
    </Screen>
  );
}

function Passage({ evidence, first, removable, onNote, onRemove }: { evidence: Evidence; first: boolean; removable: boolean; onNote(note: string | null): Promise<boolean>; onRemove(): void }) {
  const router = useRouter();
  const { colors } = useTheme();
  const [noting, setNoting] = useState(false);
  const [draft, setDraft] = useState(evidence.note ?? "");

  return (
    <View testID="evidence" style={{ paddingVertical: 14, borderTopWidth: first ? 0 : 1, borderStyle: "dashed", borderColor: colors.line }}>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`Open the passage from ${dayAndMonth(evidence.occurred_on)}`}
        onPress={() => router.navigate(`/entries/${evidence.entry_id}?moment=${evidence.moment_id}`)}
        style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
      >
        <Row style={{ columnGap: 10, rowGap: 0 }}>
          <T variant="small" weight="semibold">
            {weekday(evidence.occurred_on)}, {dayAndMonth(evidence.occurred_on)}
          </T>
          {evidence.stance === "contradicts" && (
            <T variant="small" soft>
              Says the opposite
            </T>
          )}
          {!evidence.current && (
            <T variant="small" soft>
              From an earlier reading of this entry
            </T>
          )}
        </Row>
        <T variant="readingSmall" testID="evidence-quote" style={{ marginTop: 4 }}>
          {evidence.quote}
        </T>
      </Pressable>
      {evidence.note && !noting && (
        <T variant="small" soft testID="evidence-note" style={{ marginTop: 6 }}>
          Your note: {evidence.note}
        </T>
      )}
      {noting ? (
        <View style={{ gap: 10, marginTop: 10 }}>
          <Field label="Your note on this passage" value={draft} onChangeText={setDraft} autoFocus />
          <Row>
            <Button label="Save note" onPress={async () => void ((await onNote(draft.trim() || null)) && setNoting(false))} />
            <Button quiet label="Cancel" onPress={() => (setDraft(evidence.note ?? ""), setNoting(false))} />
          </Row>
        </View>
      ) : (
        <Row style={{ marginTop: 6 }}>
          <LinkText variant="small" soft label={evidence.note ? "Change the note" : "Add a note"} onPress={() => setNoting(true)} />
          {removable && <LinkText variant="small" soft label="Remove" accessibilityLabel={`Remove the passage from ${dayAndMonth(evidence.occurred_on)}`} onPress={onRemove} />}
        </Row>
      )}
    </View>
  );
}

function LevelChangeLine({ change }: { change: LevelChange }) {
  const to = MEMORY_LEVEL_NAMES[change.new_level];
  return (
    <T variant="small" testID="level-change">
      <T variant="small" weight="semibold">
        {change.old_level === null ? to : `${MEMORY_LEVEL_NAMES[change.old_level]} to ${to}`}
      </T>
      <T variant="small" soft>
        {"  "}
        {change.reason}, {shortDate(change.created_at)}
      </T>
    </T>
  );
}

function EditMemory({ memory, onSave, onCancel }: { memory: CoreMemory; onSave(body: UpdateMemoryRequest): Promise<void>; onCancel(): void }) {
  const [statement, setStatement] = useState(memory.statement);
  const [kind, setKind] = useState<MemoryKind>(memory.kind);
  const [busy, setBusy] = useState(false);

  return (
    <View style={{ gap: 14 }}>
      <Field label="What to remember" hint="One sentence, in your words." value={statement} onChangeText={setStatement} />
      <View style={{ gap: 6 }}>
        <T variant="small" weight="semibold">
          Kind
        </T>
        <View style={{ marginLeft: -10 }}>
          <Choices small label="Kind" options={MEMORY_KIND_CHOICES} value={kind} onChange={setKind} />
        </View>
      </View>
      <Row>
        <Button
          label="Save"
          disabled={busy || !statement.trim()}
          onPress={async () => {
            setBusy(true);
            await onSave({ statement: statement.trim(), kind });
            setBusy(false);
          }}
        />
        <Button quiet label="Cancel" onPress={onCancel} />
      </Row>
    </View>
  );
}
