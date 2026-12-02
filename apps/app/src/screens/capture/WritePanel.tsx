import { useEffect, useRef, useState } from "react";
import { TextInput, type TextInputKeyPressEvent } from "react-native";
import { enqueue, newId } from "../../lib/outbox";
import { getItem, removeItem, setItem } from "../../lib/storage";
import { readingType, space, useTheme } from "../../theme";
import { CheckGlyph, Key } from "../../ui/Key";
import { MARGIN_INDENT, MARGIN_RULE, Paper } from "../../ui/Paper";
import { Hint, KeyArea, Stage, type PanelProps } from "./parts";

const DRAFT = "draft";
/** Space above the first line, which the paper's rules count from. */
const PAD = 4;

export function WritePanel({ date, ways }: PanelProps) {
  const theme = useTheme();
  const { colors } = theme;
  const [text, setText] = useState("");
  const [scrolled, setScrolled] = useState(0);
  const type = readingType(theme);
  // The margin rule sits a little inside the screen's gutter; the text starts past it.
  const ruleX = space.gutter + 6;
  const loaded = useRef(false);

  // What you were writing is still here after the app is closed and reopened.
  useEffect(() => {
    void getItem(DRAFT).then((draft) => {
      loaded.current = true;
      if (draft) setText((current) => current || draft);
    });
  }, []);
  useEffect(() => {
    if (!loaded.current) return;
    const timer = setTimeout(() => void (text ? setItem(DRAFT, text) : removeItem(DRAFT)), 400);
    return () => clearTimeout(timer);
  }, [text]);

  async function save() {
    const body = text.trim();
    if (!body) return;
    await enqueue({ id: newId(), kind: "text", origin: "live", occurredOn: date, occurredAt: new Date().toISOString() }, [{ kind: "text", text: body }]);
    setText("");
    await removeItem(DRAFT);
  }

  return (
    <>
      <Stage>
        <Paper lineHeight={type.lineHeight} top={PAD} scrolled={scrolled} ruleX={ruleX} indent={false} style={{ flex: 1, minHeight: 192 }}>
          <TextInput
            accessibilityLabel="Your entry"
            placeholder="Start writing"
            placeholderTextColor={colors.inkSoft}
            multiline
            autoFocus
            textAlignVertical="top"
            value={text}
            onChangeText={setText}
            onScroll={(event) => setScrolled(event.nativeEvent.contentOffset.y)}
            onKeyPress={(event: TextInputKeyPressEvent) => {
              const native = event.nativeEvent as { key: string; metaKey?: boolean; ctrlKey?: boolean };
              if (native.key === "Enter" && (native.metaKey || native.ctrlKey)) void save();
            }}
            style={{
              flex: 1,
              minHeight: 192,
              paddingVertical: PAD,
              paddingHorizontal: space.gutter,
              paddingLeft: theme.paper === "margin" ? ruleX + MARGIN_INDENT - MARGIN_RULE : space.gutter,
              color: colors.ink,
              ...type,
            }}
          />
        </Paper>
      </Stage>
      {ways}
      <KeyArea>
        <Key label="Save entry" glyph={<CheckGlyph color={colors.paper} />} disabled={!text.trim()} onPress={() => void save()} />
        <Hint>Save entry</Hint>
      </KeyArea>
    </>
  );
}
