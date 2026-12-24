import type { Decision, DecisionList } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { api, OfflineError } from "../../lib/api";
import { dayAndMonth } from "../../lib/dates";
import { calibrationText, verdictText } from "../../lib/decisions";
import { useForeground } from "../../lib/useForeground";
import { useTheme } from "../../theme";
import { Button, LinkText, Notice } from "../../ui/controls";
import { Screen, ScreenTitle, Section, useGo } from "../../ui/Shell";
import { T } from "../../ui/Text";

/** Decisions as they were written: those whose day has come, those still waiting, and those looked at again. */
export function Decisions() {
  const go = useGo();
  const router = useRouter();
  const [list, setList] = useState<DecisionList | null>(null);
  /** The archived ones, while they are shown. */
  const [archived, setArchived] = useState<Decision[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const showing = useRef(false);
  const ticket = useRef(0);

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    try {
      const [next, away] = await Promise.all([api<DecisionList>("/api/decisions"), showing.current ? api<DecisionList>("/api/decisions?archived=1") : null]);
      if (mine !== ticket.current) return;
      setList(next);
      setArchived(away && away.reviewed.length > 0 ? away.reviewed : null);
      showing.current = !!away && away.reviewed.length > 0;
      setProblem(null);
    } catch (error) {
      if (mine === ticket.current) setProblem(error instanceof OfflineError ? "No connection. Your decisions will load when you're back online." : "Your decisions couldn't be loaded.");
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  // Back from the background (or a hidden browser tab): another day may have come.
  useForeground(() => void load());

  function showArchived(show: boolean) {
    showing.current = show;
    if (show) return void load();
    // An answer still on its way would bring them back.
    ticket.current++;
    setArchived(null);
  }

  const calibration = list && calibrationText(list.reviewed);
  const nothing = list && list.due.length + list.waiting.length + list.reviewed.length === 0;

  return (
    <Screen>
      <LinkText variant="small" soft label="Back to look back" onPress={() => go("/look-back")} style={{ alignSelf: "flex-start", marginBottom: 24 }} />
      <ScreenTitle>Decisions</ScreenTitle>
      <T soft>What you chose, why, and what you expected, kept as you wrote it.</T>
      <Button quiet label="New decision" testID="new-decision" onPress={() => router.push("/decisions/new")} style={{ marginTop: 18, marginBottom: 28 }} />
      {problem && (
        <Notice style={{ marginBottom: 20 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}

      {nothing && <T soft>Nothing here yet.</T>}
      {list && list.due.length > 0 && (
        <Section title="To look at again">
          <Rows decisions={list.due} name="due" line={(one) => (one.review_on === list.today ? "Its day is today" : `Its day was ${dayAndMonth(one.review_on!)}`)} />
        </Section>
      )}
      {list && list.waiting.length > 0 && (
        <Section title="Waiting">
          <Rows decisions={list.waiting} name="waiting" line={(one) => `Decided on ${dayAndMonth(one.decided_on)}${one.review_on ? `. Look again on ${dayAndMonth(one.review_on)}` : ""}`} />
        </Section>
      )}
      {list && list.reviewed.length > 0 && (
        <Section title="Looked at again">
          {calibration && (
            <T soft testID="decision-calibration" style={{ marginBottom: 14 }}>
              {calibration}
            </T>
          )}
          <Rows decisions={list.reviewed} name="reviewed" line={reviewedLine} />
        </Section>
      )}

      {archived ? (
        <Section title="Archived">
          <Rows decisions={archived} name="archived" line={(one) => (one.verdict ? reviewedLine(one) : `Decided on ${dayAndMonth(one.decided_on)}`)} />
          <LinkText variant="small" soft label="Hide the archived ones" onPress={() => showArchived(false)} style={{ alignSelf: "flex-start", marginTop: 14 }} />
        </Section>
      ) : (
        list &&
        list.archived_count > 0 && <LinkText variant="small" soft testID="show-archived" label={`Show ${list.archived_count} archived`} onPress={() => showArchived(true)} style={{ alignSelf: "flex-start", marginTop: 14 }} />
      )}
    </Screen>
  );
}

const reviewedLine = (one: Decision): string => `${verdictText(one.verdict!)}. Looked at again on ${dayAndMonth(one.reviewed_on!)}`;

function Rows({ decisions, name, line }: { decisions: Decision[]; name: string; line(decision: Decision): string }) {
  const router = useRouter();
  const { colors } = useTheme();
  return (
    <View testID={`decisions-${name}`}>
      {decisions.map((decision, index) => (
        <Pressable
          key={decision.id}
          testID="decision-row"
          accessibilityRole="link"
          onPress={() => router.push(`/decisions/${decision.id}`)}
          style={({ pressed }) => ({ paddingTop: index === 0 ? 0 : 12, paddingBottom: index === decisions.length - 1 ? 0 : 12, gap: 2, borderTopWidth: index === 0 ? 0 : 1, borderColor: colors.line, opacity: pressed ? 0.7 : 1 })}
        >
          <T weight="semibold">{decision.title}</T>
          <T variant="small" soft>
            {line(decision)}
          </T>
        </Pressable>
      ))}
    </View>
  );
}
