import type { CreateLetterRequest, LetterResponse } from "@second-self/shared";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AppState, TextInput, useWindowDimensions, View, type NativeSyntheticEvent } from "react-native";
import { api, ApiError } from "../../lib/api";
import { draftKeeper } from "../../lib/draftKeeper";
import { dayAndMonth, today, weekday } from "../../lib/dates";
import { chosenSpan, dayProblem, draftOf, later, readDraft, SPANS, type LetterDraft } from "../../lib/letters";
import { letterDraft } from "../../lib/letterDraft";
import { newId } from "../../lib/outbox";
import { useForeground } from "../../lib/useForeground";
import { readingType, useTheme } from "../../theme";
import { Button, Choices, LinkText, Notice, Row } from "../../ui/controls";
import { DateField } from "../../ui/DateField";
import { MARGIN_INDENT, Paper } from "../../ui/Paper";
import { Screen, ScreenTitle, useGo } from "../../ui/Shell";
import { T } from "../../ui/Text";

const PAD = 8;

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
  /** Whether the last try to keep it on this device worked. */
  const [kept, setKept] = useState(true);
  const [unread, setUnread] = useState(false);
  const [keeper] = useState(() => draftKeeper(letterDraft, (ok) => here.current && setKept(ok)));

  function open() {
    letterDraft.read().then(
      (found) => {
        if (!here.current) return;
        setUnread(false);
        setDraft((current) => current ?? readDraft(found, today(), newId()));
      },
      // Not an empty page: writing on it would replace the letter that could not be read.
      () => here.current && setUnread(true),
    );
  }

  useEffect(() => {
    here.current = true;
    open();
    // The app may be closed any time after it leaves the foreground.
    const leaving = AppState.addEventListener("change", (state) => state !== "active" && void keeper.flush());
    return () => {
      here.current = false;
      leaving.remove();
      void keeper.flush();
    };
  }, [keeper]);
  useForeground(() => void (!draft && open()));

  function change(part: Partial<Pick<LetterDraft, "body" | "open_on">>) {
    if (!draft || sending.current) return;
    // A changed letter is another letter: an earlier try may have been saved without its answer arriving.
    const next = { ...draft, ...part, uid: newId() };
    keeper.soon(draftOf(next));
    setDraft(next);
  }

  async function sealIt() {
    if (!draft || sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    // Kept with its id before it is sent, so closing the app now cannot make a second letter of it.
    // Whatever was waiting to be kept is dropped here, so it cannot come back once the letter is sealed.
    const safe = await keeper.now(draftOf(draft));
    try {
      await api<LetterResponse>("/api/letters", { method: "POST", body: { body: draft.body, open_on: draft.open_on, client_uid: draft.uid } satisfies CreateLetterRequest });
      await keeper.done();
      if (here.current) router.dismissTo("/letters");
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : safe ? "No connection. The letter is kept on this device. Seal it when you're back online." : "No connection. Keep this page open and seal the letter when you're back online.");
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
      {unread && !draft && (
        <Notice problem>
          <T variant="small">The letter you were writing can't be read right now. Come back to it in a moment.</T>
        </Notice>
      )}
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
          {!kept && (
            <Notice problem>
              <T variant="small" testID="letter-not-kept">
                This letter couldn't be kept on this device. It will be lost if you leave before sealing it.
              </T>
            </Notice>
          )}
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
        placeholder="Dear me"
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
