import { useEffect, useRef, useState } from "react";
import { TextInput, type TextInputKeyPressEvent } from "react-native";
import { enqueue, newId } from "../../lib/outbox";
import { getItem, removeItem, setItem } from "../../lib/storage";
import { fonts, size, space, useTheme } from "../../theme";
import { CheckGlyph, Key } from "../../ui/Key";
import { Hint, KeyArea, Stage, type PanelProps } from "./parts";

const DRAFT = "draft";

export function WritePanel({ date, ways }: PanelProps) {
  const { colors } = useTheme();
  const [text, setText] = useState("");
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
        <TextInput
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
          style={{
            flex: 1,
            minHeight: 192,
            paddingVertical: 4,
            paddingHorizontal: space.gutter,
            color: colors.ink,
            fontFamily: fonts.reading,
            fontSize: size.lead,
            lineHeight: Math.round(size.lead * 1.6),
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
