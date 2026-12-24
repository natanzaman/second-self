import type { Letter, LetterList, LetterResponse } from "@second-self/shared";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, View } from "react-native";
import { api, ApiError, OfflineError } from "../../lib/api";
import { dayAndMonth, toISODate } from "../../lib/dates";
import { useForeground } from "../../lib/useForeground";
import { readingType, useTheme } from "../../theme";
import { Button, LinkText, Notice, Row } from "../../ui/controls";
import { useReducedMotion } from "../../ui/InkTrace";
import { Paper } from "../../ui/Paper";
import { Screen, ScreenTitle, useGo } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { Envelope } from "./Envelope";

/** One letter: sealed, waiting to be opened, or its text. Keyed by the letter, so nothing of one is ever shown for another. */
export function LetterScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <OneLetter key={id} id={Number(id)} />;
}

function OneLetter({ id }: { id: number }) {
  const go = useGo();
  const router = useRouter();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const [letter, setLetter] = useState<Letter | null>(null);
  const [today, setToday] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  /** The seal is breaking: the text is here but not on screen yet. */
  const [breaking, setBreaking] = useState(false);
  // State changes only after a render; two taps in one frame both see `opening` as false. The ref does not wait.
  const sending = useRef(false);
  const seal = useRef(new Animated.Value(1)).current;
  const shown = useRef(new Animated.Value(1)).current;

  const load = useCallback(() => {
    let alive = true;
    api<LetterList>("/api/letters")
      .then((list) => {
        if (!alive) return;
        const found = [...list.ready, ...list.sealed, ...list.opened].find((one) => one.id === id);
        // An answer asked for before the letter was opened does not close it again.
        setLetter((current) => (current?.opened_at ? current : (found ?? null)));
        setToday(list.today);
        setProblem(found ? null : "This letter doesn't exist.");
      })
      .catch((error) => alive && setProblem(error instanceof OfflineError ? "No connection. The letter will load when you're back online." : "This letter couldn't be loaded."));
    return () => {
      alive = false;
    };
  }, [id]);
  useFocusEffect(load);
  // Back from the background (or a hidden browser tab): its day may have come.
  useForeground(load);

  useEffect(() => {
    if (!breaking) return;
    const lift = Animated.timing(seal, { toValue: 0, duration: 650, useNativeDriver: true });
    lift.start(({ finished }) => finished && setBreaking(false));
    return () => lift.stop();
  }, [breaking, seal]);
  useEffect(() => {
    if (breaking || !letter?.opened_at) return;
    const rise = Animated.timing(shown, { toValue: 1, duration: 700, useNativeDriver: true });
    rise.start();
    return () => rise.stop();
  }, [breaking, letter?.opened_at, shown]);

  async function open() {
    if (sending.current) return;
    sending.current = true;
    setOpening(true);
    try {
      const next = (await api<LetterResponse>(`/api/letters/${id}/open`, { method: "POST" })).letter;
      if (!reduced) {
        shown.setValue(0);
        setBreaking(true);
      }
      setLetter(next);
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : "No connection. The letter is still sealed. Try again when you're back online.");
    } finally {
      sending.current = false;
      setOpening(false);
    }
  }

  const type = readingType(theme);
  const read = letter?.opened_at && !breaking;

  return (
    <Screen>
      <Row style={{ gap: 18, marginBottom: 24 }}>
        <LinkText variant="small" soft label="Back to look back" onPress={() => go("/look-back")} />
        <LinkText variant="small" soft label="All letters" onPress={() => router.dismissTo("/letters")} />
      </Row>
      {problem && (
        <Notice style={{ marginBottom: 20 }}>
          <T>{problem}</T>
        </Notice>
      )}

      {letter && read && (
        <Animated.View testID="letter-open" style={{ opacity: shown }}>
          <ScreenTitle>{`A letter from ${dayAndMonth(letter.sealed_on)}`}</ScreenTitle>
          <T variant="small" soft style={{ marginBottom: 24 }}>
            Opened {dayAndMonth(toISODate(new Date(letter.opened_at!)))}
          </T>
          <Paper lineHeight={type.lineHeight}>
            <T variant="reading" selectable testID="letter-body">
              {letter.body}
            </T>
          </Paper>
        </Animated.View>
      )}

      {letter && !read && (
        <View testID="letter-closed" style={{ alignItems: "center", gap: 22, paddingTop: 24 }}>
          <Envelope width={220} seal={seal} />
          <View style={{ alignItems: "center", gap: 4 }}>
            <T accessibilityRole="header" variant="lead" weight="semibold" style={{ textAlign: "center" }}>
              Written {dayAndMonth(letter.sealed_on)}
            </T>
            <T soft style={{ textAlign: "center" }}>
              {letter.open_on > today ? `Sealed until ${dayAndMonth(letter.open_on)}` : "Ready to open"}
            </T>
          </View>
          {letter.open_on <= today && <Button label="Open the letter" testID="open-letter" disabled={opening || breaking} onPress={() => void open()} style={{ alignSelf: "center" }} />}
        </View>
      )}
    </Screen>
  );
}
