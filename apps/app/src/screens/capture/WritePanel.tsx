import { useEffect, useRef, useState } from "react";
import { TextInput, type NativeSyntheticEvent, type TextInputKeyPressEvent, type TextInputProps } from "react-native";
import { enqueue, newId } from "../../lib/outbox";
import { getItem, removeItem, setItem } from "../../lib/storage";
import { readingType, space, useTheme } from "../../theme";
import { CheckGlyph, Key } from "../../ui/Key";
import { MARGIN_INDENT, MARGIN_RULE, Paper } from "../../ui/Paper";
import { Hint, KeyArea, Stage, type PanelProps } from "./parts";

const DRAFT = "draft";
/** Space above the first line, which the paper's rules count from. */
const PAD = 4;

export function WritePanel({ date, ways, onProblem }: PanelProps) {
  const { colors } = useTheme();
  const [text, setText] = useState("");
  const loaded = useRef(false);
  // The draft write still waiting on its timer, if any.
  const pendingDraft = useRef<(() => void) | null>(null);
  // State changes only after a render; the ref stops a second tap at once.
  const sending = useRef(false);

  // What you were writing is still here after the app is closed and reopened.
  useEffect(() => {
    void getItem(DRAFT).then((draft) => {
      loaded.current = true;
      if (draft) setText((current) => current || draft);
    });
  }, []);
  useEffect(() => {
    if (!loaded.current) return;
    const write = () => {
      pendingDraft.current = null;
      void (text ? setItem(DRAFT, text) : removeItem(DRAFT));
    };
    pendingDraft.current = write;
    const timer = setTimeout(write, 400);
    return () => clearTimeout(timer);
  }, [text]);
  // Leaving within those 400 ms keeps the last words typed.
  useEffect(() => () => pendingDraft.current?.(), []);

  async function save() {
    const body = text.trim();
    if (!body || sending.current) return;
    sending.current = true;
    onProblem(null);
    try {
      await enqueue({ id: newId(), kind: "text", origin: "live", occurredOn: date, occurredAt: new Date().toISOString() }, [{ kind: "text", text: body }]);
      pendingDraft.current = null;
      // Words typed while this was saving stay in the box.
      setText((current) => (current.startsWith(text) ? current.slice(text.length) : current));
      void removeItem(DRAFT);
    } catch {
      onProblem("Couldn't save this on the device. Your words are still here. Try again.");
    } finally {
      sending.current = false;
    }
  }

  return (
    <>
      <Stage>
        <TextBox
          accessibilityLabel="Your entry"
          placeholder="Start writing"
          placeholderTextColor={colors.inkSoft}
          multiline
          autoFocus
          textAlignVertical="top"
          value={text}
          onChangeText={setText}
          onKeyPress={(event: TextInputKeyPressEvent) => {
            const native = event.nativeEvent as { key: string; metaKey?: boolean; ctrlKey?: boolean };
            if (native.key === "Enter" && (native.metaKey || native.ctrlKey)) void save();
          }}
        />
      </Stage>
      {ways}
      <KeyArea>
        <Key label="Save entry" glyph={<CheckGlyph color={colors.paper} />} disabled={!text.trim()} onPress={() => void save()} />
        <Hint>Save entry</Hint>
      </KeyArea>
    </>
  );
}

/** How far a scrolled text box has moved, read the same way on a phone and in a browser. */
function scrollTopOf(event: NativeSyntheticEvent<unknown>): number {
  // A phone reports contentOffset; react-native-web hands over the DOM event, whose target is the textarea.
  const native = event.nativeEvent as { contentOffset?: { y?: number }; target?: { scrollTop?: number } } | undefined;
  const target = (event as unknown as { target?: { scrollTop?: number } }).target;
  return native?.contentOffset?.y ?? native?.target?.scrollTop ?? target?.scrollTop ?? 0;
}

/**
 * The writing box on the look's paper. The rules follow the text as it
 * scrolls; only this box re-renders for that, only on a ruled or dotted
 * paper, and only when the rules' offset within a line changes.
 */
function TextBox(props: TextInputProps) {
  const theme = useTheme();
  const type = readingType(theme);
  const [offset, setOffset] = useState(0);
  // The margin rule sits a little inside the screen's gutter; the text starts past it.
  const ruleX = space.gutter + 6;
  return (
    <Paper lineHeight={type.lineHeight} top={PAD} scrolled={offset} ruleX={ruleX} indent={false} style={{ flex: 1, minHeight: 192 }}>
      <TextInput
        {...props}
        onScroll={theme.paper === "plain" ? undefined : (event) => setOffset(Math.round(scrollTopOf(event) % type.lineHeight))}
        style={{
          flex: 1,
          minHeight: 192,
          paddingVertical: PAD,
          paddingHorizontal: space.gutter,
          paddingLeft: theme.paper === "margin" ? ruleX + MARGIN_INDENT - MARGIN_RULE : space.gutter,
          color: theme.colors.ink,
          ...type,
        }}
      />
    </Paper>
  );
}
