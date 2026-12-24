import type {
  AddEvidenceRequest,
  CoreMemory,
  CoreMemoryDetail,
  CoreMemoryList,
  CreateMemoryRequest,
  EvidenceStance,
  ItemKind,
  MemoryKind,
} from "@second-self/shared";
import { MEMORY_KIND_NAMES, MEMORY_KINDS } from "@second-self/shared/values";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { api } from "../lib/api";
import { useTheme } from "../theme";
import { Button, Choices, Field, LinkText, Row } from "../ui/controls";
import { T } from "../ui/Text";
import { failureText, Quote } from "./SuggestionBlock";

/** The kinds as plain choices. */
export const MEMORY_KIND_CHOICES = MEMORY_KINDS.map((kind) => ({ value: kind, label: MEMORY_KIND_NAMES[kind] }));

/** What an item found in a moment most plainly is, kept as a core memory. Events are not offered. */
export const KIND_FOR_ITEM: Partial<Record<ItemKind, MemoryKind>> = { accomplishment: "accomplishment", self_description: "identity", intention: "goal" };

export interface Passage {
  moment_id: number;
  /** The words shown as the evidence: the whole moment, or an item's own quote. */
  quote: string;
  /** Only for an item found in the moment: its text as the statement, and its kind. */
  statement?: string;
  kind?: MemoryKind;
  /** Sent as the exact quote. Left out for a whole moment, which the server then quotes in full. */
  exact?: boolean;
}

interface Props {
  passage: Passage;
  onSaved(detail: CoreMemoryDetail): void;
  onCancel(): void;
}

/**
 * "Remember this": the passage shown as the evidence, and the one sentence you
 * want kept. For a bare moment the sentence starts empty; nothing is suggested.
 * Or the passage goes under a core memory you already have.
 */
export function RememberForm({ passage, onSaved, onCancel }: Props) {
  const { colors } = useTheme();
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [statement, setStatement] = useState(passage.statement ?? "");
  const [kind, setKind] = useState<MemoryKind | "none">(passage.kind ?? "none");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const quote = passage.exact ? passage.quote : undefined;
  // State changes only after a render; two taps in one frame both see busy as false. The ref does not wait.
  const sending = useRef(false);

  async function save(path: string, body: CreateMemoryRequest | AddEvidenceRequest) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      onSaved(await api<CoreMemoryDetail>(path, { method: "POST", body }));
    } catch (error) {
      setProblem(failureText(error));
      setBusy(false);
      sending.current = false;
    }
  }

  return (
    <View testID="remember-form" style={{ gap: 14, marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderStyle: "dashed", borderColor: colors.line }}>
      <T variant="small" weight="semibold">
        The passage
      </T>
      <Quote>{passage.quote}</Quote>

      {mode === "new" ? (
        <>
          <Field label="What to remember" hint="One sentence, in your words." value={statement} onChangeText={setStatement} />
          <View style={{ gap: 6 }}>
            <T variant="small" weight="semibold">
              Kind
            </T>
            <View style={{ marginLeft: -10 }}>
              <Choices small label="Kind" options={MEMORY_KIND_CHOICES} value={kind} onChange={setKind} />
            </View>
          </View>
          <Field label="A note on this passage" hint="Optional." value={note} onChangeText={setNote} />
          <Row>
            <Button
              label="Save"
              disabled={busy || !statement.trim() || kind === "none"}
              onPress={() => kind !== "none" && void save("/api/memories", { moment_id: passage.moment_id, statement: statement.trim(), kind, quote, note: note.trim() || null })}
            />
            <Button quiet label="Cancel" onPress={onCancel} />
            <LinkText variant="small" label="Add to one you already have" onPress={() => setMode("existing")} />
          </Row>
        </>
      ) : (
        <AddToExisting
          busy={busy}
          onCancel={onCancel}
          onBack={() => setMode("new")}
          onAdd={(memory, stance) => void save(`/api/memories/${memory.id}/evidence`, { moment_id: passage.moment_id, quote, stance })}
        />
      )}

      {problem && (
        <T variant="small" weight="semibold" color={colors.alert} accessibilityRole="alert">
          {problem}
        </T>
      )}
    </View>
  );
}

const STANCES: { value: EvidenceStance; label: string }[] = [
  { value: "supports", label: "It supports it" },
  { value: "contradicts", label: "It says the opposite" },
];

function AddToExisting({ busy, onAdd, onBack, onCancel }: { busy: boolean; onAdd(memory: CoreMemory, stance: EvidenceStance): void; onBack(): void; onCancel(): void }) {
  const { colors } = useTheme();
  const [memories, setMemories] = useState<CoreMemory[] | null>(null);
  const [chosen, setChosen] = useState<CoreMemory | null>(null);
  const [stance, setStance] = useState<EvidenceStance>("supports");
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api<CoreMemoryList>("/api/memories")
      .then((list) => alive && setMemories(list.memories))
      .catch((error) => alive && setProblem(failureText(error)));
    return () => {
      alive = false;
    };
  }, []);

  if (chosen) {
    return (
      <>
        <T testID="remember-target">
          Adds this passage to: <T weight="semibold">{chosen.statement}</T>
        </T>
        <View style={{ marginLeft: -10 }}>
          <Choices small label="How this passage stands" options={STANCES} value={stance} onChange={setStance} />
        </View>
        <Row>
          <Button label="Add the passage" disabled={busy} onPress={() => onAdd(chosen, stance)} />
          <Button quiet label="Pick another" onPress={() => setChosen(null)} />
          <LinkText variant="small" label="Cancel" onPress={onCancel} />
        </Row>
      </>
    );
  }

  return (
    <>
      <T variant="small" weight="semibold">
        Add it to
      </T>
      {problem && (
        <T variant="small" soft>
          {problem}
        </T>
      )}
      {memories?.length === 0 && (
        <T variant="small" soft>
          There are no core memories yet.
        </T>
      )}
      <View>
        {memories?.map((memory, index) => (
          <Pressable
            key={memory.id}
            accessibilityRole="button"
            accessibilityLabel={`Add to: ${memory.statement}`}
            testID="remember-candidate"
            onPress={() => setChosen(memory)}
            style={({ pressed }) => ({ paddingVertical: 10, borderTopWidth: index === 0 ? 0 : 1, borderStyle: "dashed", borderColor: colors.line, opacity: pressed ? 0.7 : 1 })}
          >
            <T weight="medium">{memory.statement}</T>
            <T variant="small" soft>
              {MEMORY_KIND_NAMES[memory.kind]}, {memory.level_name}
            </T>
          </Pressable>
        ))}
      </View>
      <Row>
        <Button quiet label="Make a new one instead" onPress={onBack} />
        <LinkText variant="small" label="Cancel" onPress={onCancel} />
      </Row>
    </>
  );
}
