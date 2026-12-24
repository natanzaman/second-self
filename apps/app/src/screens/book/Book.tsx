import { useRef, useState } from "react";
import { View } from "react-native";
import { ApiError, OfflineError } from "../../lib/api";
import { rangeFor, type Stretch } from "../../lib/book";
import { dayAndMonth, today } from "../../lib/dates";
import { openBook, openBookHint, openBookLabel } from "../../lib/openBook";
import { useTheme } from "../../theme";
import { Button, Choices, LinkText, Notice, Row } from "../../ui/controls";
import { DateField } from "../../ui/DateField";
import { Screen, ScreenTitle, useGo } from "../../ui/Shell";
import { T } from "../../ui/Text";

/** Some days of the journal laid out as a book to print or keep. */
export function Book() {
  const go = useGo();
  const now = today();
  const [stretch, setStretch] = useState<Stretch>("this");
  const [days, setDays] = useState(() => ({ from: `${now.slice(0, 7)}-01`, to: now }));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const range = rangeFor(stretch, now, days);

  async function open() {
    if (!range || working.current) return;
    working.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await openBook(range);
    } catch (error) {
      if (error instanceof OfflineError) setProblem("No connection. The book can be made when you're back online.");
      else setProblem(error instanceof ApiError || (error instanceof Error && error.message.startsWith("The browser")) ? error.message : "The book couldn't be made. Try again.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  function choose(next: Partial<typeof days>) {
    setDays((current) => ({ ...current, ...next }));
    setProblem(null);
  }

  return (
    <Screen>
      <LinkText variant="small" soft label="Back to look back" onPress={() => go("/look-back")} style={{ alignSelf: "flex-start", marginBottom: 24 }} />
      <ScreenTitle>Make a book</ScreenTitle>
      <T soft style={{ marginBottom: 24 }}>
        Your entries in order, with their photographed pages, laid out for printing. Archived entries are left out.
      </T>

      {/* Its words line up with the rest of the page. */}
      <View style={{ marginLeft: -12 }}>
        <Choices
          label="Which days"
          value={stretch}
          onChange={(next) => {
            setStretch(next);
            setProblem(null);
          }}
          options={[
            { value: "this", label: "This year" },
            { value: "last", label: "Last year" },
            { value: "days", label: "Two dates" },
          ]}
        />
      </View>

      {stretch === "days" && (
        <Row style={{ marginTop: 20, columnGap: 28 }}>
          <Day title="From" value={days.from} onChange={(from) => choose({ from })} />
          <Day title="To" value={days.to} onChange={(to) => choose({ to })} />
        </Row>
      )}
      {!range && (
        <T variant="small" soft testID="book-order" style={{ marginTop: 14 }}>
          The first day comes after the last.
        </T>
      )}

      <View style={{ marginTop: 28, gap: 12 }}>
        <Button testID="book-open" label={busy ? "Getting it ready" : openBookLabel} disabled={busy || !range} onPress={() => void open()} />
        <T variant="small" soft>
          {openBookHint}
        </T>
      </View>
      {problem && (
        <Notice problem style={{ marginTop: 20 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}
    </Screen>
  );
}

function Day({ title, value, onChange }: { title: string; value: string; onChange(date: string): void }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: 8 }}>
      <T variant="small" soft>
        {title}
      </T>
      <DateField inline value={value} label={title === "From" ? "First day of the book" : "Last day of the book"} onChange={onChange}>
        <T weight="medium" style={{ textDecorationLine: "underline", textDecorationColor: colors.line }}>
          {dayAndMonth(value)}
        </T>
      </DateField>
    </View>
  );
}
