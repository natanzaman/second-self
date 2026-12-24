import type { CreateLetterRequest, LetterResponse } from "@second-self/shared";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { TextInput, useWindowDimensions, View, type NativeSyntheticEvent } from "react-native";
import { api, ApiError } from "../../lib/api";
import { dayAndMonth, today, weekday } from "../../lib/dates";
import { chosenSpan, dayProblem, draftOf, later, readDraft, SPANS, type LetterDraft } from "../../lib/letters";
import { newId } from "../../lib/outbox";
import { getItem, removeItem, setItem } from "../../lib/storage";
import { readingType, useTheme } from "../../theme";
import { Button, Choices, LinkText, Notice, Row } from "../../ui/controls";
import { DateField } from "../../ui/DateField";
import { MARGIN_INDENT, Paper } from "../../ui/Paper";
import { Screen, ScreenTitle, useGo } from "../../ui/Shell";
import { T } from "../../ui/Text";

const DRAFT = "letter-draft";
const PAD = 8;

const keep = (draft: LetterDraft) => {
  const kept = draftOf(draft);
  return kept ? setItem(DRAFT, kept) : removeItem(DRAFT);
};

/** Writing a letter to a later self. Until it is sealed, what is written stays on this device. */
export function NewLetter() {
  const go = useGo();
  const router = useRouter();
  const [draft, setDraft] = useState<LetterDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // State changes only after a render; two taps in one frame both see `busy` as false. The refs do not wait.
  const sending = useRef(false);
  const here = useRef(true);
  /** What has been written and not yet put away on the device. */
  const unkept = useRef<LetterDraft | null>(null);

  useEffect(() => {
    here.current = true;
    void getItem(DRAFT).then((kept) => here.current && setDraft(readDraft(kept, today(), newId())));
    return () => {
      here.current = false;
      if (unkept.current) void keep(unkept.current);
    };
  }, []);
  useEffect(() => {
    if (!draft || unkept.current !== draft) return;
    const timer = setTimeout(() => {
      unkept.current = null;
      void keep(draft);
    }, 400);
    return () => clearTimeout(timer);
  }, [draft]);

  function change(part: Partial<Pick<LetterDraft, "body" | "open_on">>) {
    if (!draft || sending.current) return;
    // A changed letter is another letter: an earlier try may have been saved without its answer arriving.
    const next = { ...draft, ...part, uid: newId() };
    unkept.current = next;
    setDraft(next);
  }

  async function sealIt() {
    if (!draft || sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    // Kept with its id before it is sent, so closing the app now cannot make a second letter of it.
    unkept.current = null;
    await keep(draft);
    try {
      await api<LetterResponse>("/api/letters", { method: "POST", body: { body: draft.body, open_on: draft.open_on, client_uid: draft.uid } satisfies CreateLetterRequest });
      await removeItem(DRAFT);
      if (here.current) router.dismissTo("/letters");
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : "No connection. The letter is kept on this device. Seal it when you're back online.");
      setBusy(false);
      sending.current = false;
    }
  }

  const wrongDay = draft && dayProblem(draft.open_on, today());

  return (
    <Screen>
      <Row style={{ gap: 18, marginBottom: 24 }}>
        <LinkText variant="small" soft label="Back to look back" onPress={() => go("/look-back")} />
        <LinkText variant="small" soft label="All letters" onPress={() => router.dismissTo("/letters")} />
      </Row>
      <ScreenTitle>A letter to later</ScreenTitle>
      {draft && (
        <View style={{ gap: 20, marginTop: 8 }}>
          <LetterBox value={draft.body} editable={!busy} onChange={(body) => change({ body })} />
          <View style={{ gap: 6 }}>
            <T variant="small" weight="semibold">
              Open it in
            </T>
            <View style={{ marginLeft: -10 }}>
              <Choices small label="Open it in" options={[...SPANS]} value={chosenSpan(draft.open_on, today())} onChange={(span) => change({ open_on: later(today(), Number(span)) })} />
            </View>
            <DateField label="The day it opens" value={draft.open_on} disabled={busy} allowFuture onChange={(open_on) => change({ open_on })}>
              <View style={{ minHeight: 44, justifyContent: "center" }}>
                <T testID="letter-day" style={{ textDecorationLine: "underline" }}>
                  {`${weekday(draft.open_on)}, ${dayAndMonth(draft.open_on)}`}
                </T>
              </View>
            </DateField>
          </View>
          <T variant="small" soft testID="letter-promise">
            {wrongDay ?? `Once sealed, it cannot be read or changed until ${dayAndMonth(draft.open_on)}.`}
          </T>
          {problem && (
            <Notice problem>
              <T variant="small">{problem}</T>
            </Notice>
          )}
          <Button label="Seal the letter" testID="seal-letter" disabled={busy || !draft.body.trim() || !!wrongDay} onPress={() => void sealIt()} />
        </View>
      )}
    </Screen>
  );
}

/** The writing field on the look's paper; its rules follow the text as it scrolls. */
function LetterBox({ value, editable, onChange }: { value: string; editable: boolean; onChange(text: string): void }) {
  const theme = useTheme();
  const { colors } = theme;
  const type = readingType(theme);
  const [offset, setOffset] = useState(0);
  const [focused, setFocused] = useState(false);
  const height = Math.max(260, Math.round(useWindowDimensions().height * 0.45));

  function scrolled(event: NativeSyntheticEvent<unknown>) {
    // A phone reports contentOffset; a browser's event comes from the textarea itself.
    const native = event.nativeEvent as { contentOffset?: { y?: number } } | undefined;
    const { target } = event as unknown as { target?: { scrollTop?: number } };
    setOffset(Math.round((native?.contentOffset?.y ?? target?.scrollTop ?? 0) % type.lineHeight));
  }

  return (
    <Paper lineHeight={type.lineHeight} top={PAD} scrolled={offset} indent={false} style={{ height, borderBottomWidth: 1.5, borderColor: focused ? colors.ink : colors.line }}>
      <TextInput
        accessibilityLabel="Your letter"
        testID="letter-text"
        placeholder="Start writing"
        placeholderTextColor={colors.inkSoft}
        multiline
        editable={editable}
        textAlignVertical="top"
        value={value}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onScroll={theme.paper === "plain" ? undefined : scrolled}
        style={{ flex: 1, paddingVertical: PAD, paddingHorizontal: 0, paddingLeft: theme.paper === "margin" ? MARGIN_INDENT : 0, color: colors.ink, ...type }}
      />
    </Paper>
  );
}
