import type { Decision, DecisionList, DecisionResponse, DecisionVerdict } from "@second-self/shared";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import { api, OfflineError } from "../../lib/api";
import { dayAndMonth, today } from "../../lib/dates";
import { confidenceText, reviewDay, VERDICT_CHOICES, verdictText } from "../../lib/decisions";
import { useForeground } from "../../lib/useForeground";
import { displayType, size, useTheme } from "../../theme";
import { leave, useUnsaved } from "../../ui/confirm";
import { Button, Choices, Field, LinkText, Notice, Row } from "../../ui/controls";
import { Screen, ScreenTitle, Section, useGo, useWide } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { DecisionForm } from "./DecisionForm";
import { pickFor, ReviewPicker } from "./ReviewPicker";
import { useSaving } from "./useSaving";

/** The decision with this id, wherever it is kept, and the journal's today. */
async function find(id: number): Promise<{ decision: Decision | null; today: string }> {
  const list = await api<DecisionList>("/api/decisions");
  const here = [...list.due, ...list.waiting, ...list.reviewed].find((one) => one.id === id);
  if (here || list.archived_count === 0) return { decision: here ?? null, today: list.today };
  const archived = await api<DecisionList>("/api/decisions?archived=1");
  return { decision: archived.reviewed.find((one) => one.id === id) ?? null, today: archived.today };
}

export function DecisionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <DecisionPage key={id} id={Number(id)} />;
}

/** One decision: what was written then, and beside it how it turned out. */
function DecisionPage({ id }: { id: number }) {
  const go = useGo();
  const router = useRouter();
  const wide = useWide();
  const theme = useTheme();
  const [found, setFound] = useState<{ decision: Decision; today: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<"edit" | "outcome" | "day" | null>(null);
  const change = useSaving();
  /** Goes up with every change saved: an answer asked for before it is out of date. */
  const saved = useRef(0);

  const load = useCallback(() => {
    let alive = true;
    const before = saved.current;
    find(id)
      .then(({ decision, today: now }) => {
        if (!alive || before !== saved.current) return;
        setFound(decision && { decision, today: now });
        setProblem(decision ? null : "This decision doesn't exist.");
      })
      .catch((error) => alive && setProblem(error instanceof OfflineError ? "No connection. This decision will load when you're back online." : "This decision couldn't be loaded."));
    return () => {
      alive = false;
    };
  }, [id]);
  useFocusEffect(load);
  useForeground(load);

  const top = (
    <Row style={{ gap: 18, marginBottom: 24 }}>
      <LinkText variant="small" soft label="Back to look back" onPress={() => void leave(() => go("/look-back"))} />
      <LinkText variant="small" soft label="All decisions" onPress={() => void leave(() => router.dismissTo("/decisions"))} />
    </Row>
  );
  const notice = problem && (
    <Notice style={{ marginBottom: 20 }}>
      <T>{problem}</T>
    </Notice>
  );

  if (!found) {
    return (
      <Screen>
        {top}
        {notice}
      </Screen>
    );
  }

  const { decision } = found;
  const due = decision.verdict === null && decision.review_on !== null && decision.review_on <= found.today;
  const keep = (next: Decision) => {
    saved.current++;
    setFound((current) => current && { ...current, decision: next });
    setOpen(null);
  };
  const archive = (action: "archive" | "unarchive") =>
    void change.save(() => api<DecisionResponse>(`/api/decisions/${id}/${action}`, { method: "POST" }), (response) => keep(response.decision));

  if (open === "edit") {
    return (
      <Screen>
        {top}
        <ScreenTitle>Edit decision</ScreenTitle>
        <DecisionForm decision={decision} onSaved={keep} onCancel={() => setOpen(null)} />
      </Screen>
    );
  }

  const sure = confidenceText(decision.confidence);
  const then = (
    <View testID="decision-then" style={{ gap: 18 }}>
      {decision.why && <Written label="Why">{decision.why}</Written>}
      {decision.expected && <Written label="What you expected">{decision.expected}</Written>}
      {sure && <Written label="How sure you were">{sure}</Written>}
      {!decision.why && !decision.expected && !sure && <T soft>Only the decision itself was written down.</T>}
    </View>
  );

  return (
    <Screen>
      {top}
      {notice}
      <T variant="lead" soft>
        Decided on {dayAndMonth(decision.decided_on)}
      </T>
      <T accessibilityRole="header" testID="decision-heading" style={[displayType(theme, { fontSize: size.h1, lineHeight: 38, letterSpacing: -0.64 }), { marginTop: 2 }]}>
        {decision.title}
      </T>
      {decision.archived && (
        <Notice style={{ marginTop: 16 }}>
          <T>
            This decision is archived. It is kept, but left out of the list. <LinkText label="Bring it back" onPress={() => archive("unarchive")} />
          </T>
        </Notice>
      )}
      {change.problem && (
        <Notice problem style={{ marginTop: 16 }}>
          <T>{change.problem}</T>
        </Notice>
      )}
      <Row style={{ gap: 18, marginTop: 14, marginBottom: 28, minHeight: 20 }}>
        {decision.editable && <LinkText variant="small" label="Edit" testID="decision-edit" onPress={() => setOpen("edit")} />}
        {!decision.archived && <LinkText variant="small" label="Archive" testID="decision-archive" onPress={() => archive("archive")} />}
      </Row>

      {decision.verdict && open !== "outcome" ? (
        <View style={{ flexDirection: wide ? "row" : "column", columnGap: 40 }}>
          <View style={wide && { flex: 1 }}>
            <Section title="What you wrote then">{then}</Section>
          </View>
          <View style={wide && { flex: 1 }}>
            <Section title="How it turned out">
              <View testID="decision-outcome" style={{ gap: 10 }}>
                <T weight="semibold">{verdictText(decision.verdict)}</T>
                {decision.outcome && <T variant="readingSmall">{decision.outcome}</T>}
                <T variant="small" soft>
                  Looked at again on {dayAndMonth(decision.reviewed_on!)}
                </T>
                <LinkText variant="small" label="Change this" testID="decision-change-outcome" onPress={() => setOpen("outcome")} style={{ alignSelf: "flex-start" }} />
              </View>
            </Section>
          </View>
        </View>
      ) : (
        <>
          <Section title="What you wrote then">{then}</Section>
          <Section title="How did it turn out?">
            {/* Choosing another day leaves what is already typed here alone. */}
            {(due || open === "outcome") && <OutcomeForm decision={decision} onSaved={keep} onCancel={open === "outcome" ? () => setOpen(null) : undefined} />}
            {!decision.verdict && open !== "outcome" && (
              <View style={{ gap: 12, marginTop: due ? 24 : 0 }}>
                <T soft testID="decision-when">
                  {decision.review_on === null ? "No day set to look at it again." : due ? `Its day to look again: ${dayAndMonth(decision.review_on)}.` : `To look at again on ${dayAndMonth(decision.review_on)}.`}
                </T>
                {open === "day" ? (
                  <DayForm decision={decision} onSaved={keep} onCancel={() => setOpen(null)} />
                ) : (
                  <Row style={{ gap: 18 }}>
                    {!due && <LinkText variant="small" label="Say how it turned out" testID="decision-review" onPress={() => setOpen("outcome")} />}
                    <LinkText variant="small" soft label={decision.review_on ? "Change the day" : "Set a day"} testID="decision-change-day" onPress={() => setOpen("day")} />
                  </Row>
                )}
              </View>
            )}
          </Section>
        </>
      )}
    </Screen>
  );
}

function Written({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ gap: 4 }}>
      <T variant="small" weight="semibold" soft>
        {label}
      </T>
      <T variant="readingSmall">{children}</T>
    </View>
  );
}

interface FormProps {
  decision: Decision;
  onSaved(decision: Decision): void;
  onCancel?: () => void;
}

/** The answer to "How did it turn out?", the first time or put right later. */
function OutcomeForm({ decision, onSaved, onCancel }: FormProps) {
  const [verdict, setVerdict] = useState<DecisionVerdict | "none">(decision.verdict ?? "none");
  const [outcome, setOutcome] = useState(decision.outcome ?? "");
  const { busy, problem, save } = useSaving();
  useUnsaved(outcome !== (decision.outcome ?? ""));
  return (
    <View testID="decision-outcome-form" style={{ gap: 16 }}>
      <View style={{ marginLeft: -10 }}>
        <Choices<DecisionVerdict | "none"> small label="How it went" options={VERDICT_CHOICES} value={verdict} onChange={setVerdict} />
      </View>
      <Field label="What happened" testID="decision-outcome-text" value={outcome} onChangeText={setOutcome} maxLength={20_000} multiline inputStyle={{ minHeight: 110, textAlignVertical: "top" }} />
      {problem && (
        <Notice problem>
          <T>{problem}</T>
        </Notice>
      )}
      <Row>
        <Button
          label="Save"
          testID="decision-outcome-save"
          disabled={busy || verdict === "none"}
          onPress={() => void save(() => api<DecisionResponse>(`/api/decisions/${decision.id}/review`, { method: "POST", body: { verdict, outcome: outcome.trim() ? outcome : null } }), (response) => onSaved(response.decision))}
        />
        {onCancel && <Button quiet label="Cancel" disabled={busy} onPress={() => void leave(onCancel)} />}
      </Row>
    </View>
  );
}

function DayForm({ decision, onSaved, onCancel }: FormProps) {
  const [pick, setPick] = useState(() => pickFor(decision.review_on));
  const { busy, problem, save } = useSaving();
  return (
    <View testID="decision-day-form" style={{ gap: 16 }}>
      <ReviewPicker value={pick} onChange={setPick} />
      {problem && (
        <Notice problem>
          <T>{problem}</T>
        </Notice>
      )}
      <Row>
        <Button
          label="Save the day"
          testID="decision-day-save"
          disabled={busy}
          onPress={() =>
            void save(
              () => api<DecisionResponse>(`/api/decisions/${decision.id}`, { method: "PATCH", body: { review_on: reviewDay(pick.choice, today(), pick.picked) } }),
              (response) => onSaved(response.decision),
            )
          }
        />
        <Button quiet label="Cancel" disabled={busy} onPress={onCancel} />
      </Row>
    </View>
  );
}
