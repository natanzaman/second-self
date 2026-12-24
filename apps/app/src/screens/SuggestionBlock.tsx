import type { AcceptSuggestionRequest, AnswerSuggestionRequest, PartOfDay, Suggestion, SuggestionDecision, SuggestionProposal } from "@second-self/shared";
import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { api, ApiError, OfflineError } from "../lib/api";
import { today } from "../lib/dates";
import { refreshInboxCount } from "../lib/inbox";
import { entryPhrase, joinMoment, outcomeText, PART_NAMES, proposalText, splitMoment, SUGGESTION_NAMES } from "../lib/when";
import { useTheme } from "../theme";
import { Button, Choices, Field, LinkText, Row } from "../ui/controls";
import { DateInput, TimeInput } from "../ui/pickers";
import { T } from "../ui/Text";
import { Card } from "./tracks/parts";
import { TrackOffer } from "./tracks/TrackOffer";

/** What to say when something you tried did not reach the journal. */
export function failureText(error: unknown): string {
  if (error instanceof OfflineError) return "Can't reach the journal, so nothing was changed. Try again when you're back online.";
  if (error instanceof ApiError) return error.message;
  return "That didn't go through. Try again.";
}

/** The words a suggestion, task or item came from, set as a quotation. */
export function Quote({ children }: { children: string }) {
  const { colors, readingScale } = useTheme();
  return (
    <View style={{ borderLeftWidth: 2, borderColor: colors.line, paddingLeft: 12 }}>
      <T variant="readingSmall" soft testID="quote" style={{ fontSize: Math.round(16 * readingScale), lineHeight: Math.round(25 * readingScale) }}>
        {children}
      </T>
    </View>
  );
}

interface Props {
  suggestion: Suggestion;
  /** Called with the suggestion as it now stands, after every decision or undo. */
  onChange(suggestion: Suggestion): void;
  /** Leaves out the kind and where it came from, when the surroundings already say so. */
  plain?: boolean;
  /** One line of a day's plan: the plan has a single button that accepts every line, so this one offers only edit and dismiss. */
  inPlan?: boolean;
  /** A done check set small, for the pop-up after an entry: the question, the words in one soft line, two small buttons. */
  compact?: boolean;
}

/**
 * One suggestion: the words that triggered it, what is proposed, and the three
 * things you can do with it. Nothing becomes a task, a schedule item or a
 * reminder until you accept it here.
 */
export function SuggestionBlock({ suggestion, onChange, plain, inPlan, compact }: Props) {
  const router = useRouter();
  const { colors } = useTheme();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const pending = suggestion.status === "pending";
  const asksSomething = suggestion.kind === "question" || suggestion.kind === "check_in";
  // A done check: an entry seemed to say this was done. Yes applies it; "Not really" changes nothing.
  const confirming = suggestion.kind === "done_check";
  // A reminder needs a time and a schedule item needs a day before it can be accepted as it stands.
  const passed = suggestion.kind === "reminder" && !!suggestion.proposal.remind_at && Date.parse(suggestion.proposal.remind_at) <= Date.now();
  const incomplete = (suggestion.kind === "reminder" && (!suggestion.proposal.remind_at || passed)) || (suggestion.kind === "schedule_block" && !suggestion.proposal.date);

  async function decide(path: string, body?: unknown) {
    if (busy) return; // one decision at a time: the links have no disabled state
    setBusy(true);
    setProblem(null);
    try {
      const decision = await api<SuggestionDecision>(`/api/suggestions/${suggestion.id}/${path}`, { method: "POST", body: body ?? {} });
      setEditing(false);
      onChange(decision.suggestion);
      void refreshInboxCount();
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      setBusy(false);
    }
  }

  // Once accepted with changes, what stands is your version: the proposal with your changes over it.
  const stands: SuggestionProposal = suggestion.status === "accepted" && suggestion.edited && suggestion.decision ? { ...suggestion.proposal, ...(suggestion.decision as SuggestionProposal) } : suggestion.proposal;
  const title = (suggestion.status === "accepted" && stands.title) || suggestion.title;
  const detail = proposalText(suggestion.kind, stands);
  // A track offer waiting for you is a card of its own, with its controls always open.
  const offer = suggestion.kind === "track" && pending;

  const small = !!compact && confirming;
  const block = (
    <View testID="suggestion" accessibilityLabel={`${SUGGESTION_NAMES[suggestion.kind]}: ${suggestion.title}`} style={{ gap: small ? 6 : 10 }}>
      {!plain && !inPlan && (
        <Row style={{ columnGap: 10, rowGap: 0 }}>
          <T variant="small" weight="bold">
            {SUGGESTION_NAMES[suggestion.kind]}
          </T>
          {suggestion.entry_id != null && suggestion.occurred_on && (
            <LinkText
              variant="small"
              soft
              label={`From ${entryPhrase(suggestion.occurred_on)}`}
              accessibilityLabel="Open the passage this came from"
              onPress={() => router.navigate(`/entries/${suggestion.entry_id}${suggestion.moment_id ? `?moment=${suggestion.moment_id}` : ""}`)}
            />
          )}
        </Row>
      )}

      {suggestion.quote && !small && <Quote>{suggestion.quote}</Quote>}

      {offer && <TrackOffer suggestion={suggestion} busy={busy} onAccept={(changes) => void decide("accept", { changes } satisfies AcceptSuggestionRequest)} onDismiss={() => void decide("dismiss")} />}

      {!editing && !offer && (
        <View>
          {confirming && detail !== "" ? (
            // A done check is a question about the words quoted above: the question is the line,
            // since its title only says the quote again.
            <T variant={small ? "body" : "lead"} weight="medium" testID="suggestion-detail">
              {detail}
            </T>
          ) : (
            <>
              <T variant="lead" weight="medium" testID="suggestion-title">
                {title}
              </T>
              {detail !== "" && (
                <T variant="small" soft testID="suggestion-detail" style={{ marginTop: 2 }}>
                  {detail}
                </T>
              )}
            </>
          )}
        </View>
      )}

      {small && suggestion.quote && (
        <T variant="small" soft testID="quote">
          “{suggestion.quote}”
        </T>
      )}

      {pending && editing && <EditProposal suggestion={suggestion} busy={busy} onCancel={() => setEditing(false)} onAccept={(changes) => void decide("accept", { changes } satisfies AcceptSuggestionRequest)} />}

      {pending && !editing && asksSomething && (
        <Row>
          {(suggestion.proposal.options ?? []).map((option) => (
            <Button key={option.value} quiet label={option.label} disabled={busy} onPress={() => void decide("answer", { value: option.value } satisfies AnswerSuggestionRequest)} />
          ))}
          <LinkText label="Dismiss" accessibilityLabel={`Dismiss: ${suggestion.title}`} onPress={() => void decide("dismiss")} />
        </Row>
      )}

      {pending && confirming && (
        // Yes sits just left of "Not really", which is in the right corner.
        <Row style={{ justifyContent: "flex-end" }}>
          <Button label="Yes" accessibilityLabel={`Yes: ${detail}`} disabled={busy} style={small ? { minHeight: 36, paddingHorizontal: 16 } : undefined} onPress={() => void decide("accept", {})} />
          <Button quiet label="Not really" accessibilityLabel={`Not really: ${detail}`} disabled={busy} style={small ? { minHeight: 36, paddingHorizontal: 14, borderWidth: 0 } : undefined} onPress={() => void decide("dismiss")} />
        </Row>
      )}

      {pending && !editing && !asksSomething && !confirming && inPlan && !offer && (
        <Row>
          <LinkText variant="small" label="Edit" accessibilityLabel={`Edit: ${suggestion.title}`} onPress={() => setEditing(true)} />
          <LinkText variant="small" label="Dismiss" accessibilityLabel={`Dismiss: ${suggestion.title}`} onPress={() => void decide("dismiss")} />
        </Row>
      )}

      {pending && !editing && !asksSomething && !confirming && !inPlan && !offer && (
        <Row>
          {incomplete ? (
            <Button label={suggestion.kind === "reminder" ? (passed ? "Pick a new time" : "Pick a time") : "Pick a day"} disabled={busy} onPress={() => setEditing(true)} />
          ) : (
            <Button label="Accept" accessibilityLabel={`Accept: ${suggestion.title}`} disabled={busy} onPress={() => void decide("accept", {})} />
          )}
          {!incomplete && <Button quiet label="Edit" accessibilityLabel={`Edit: ${suggestion.title}`} disabled={busy} onPress={() => setEditing(true)} />}
          <LinkText label="Dismiss" accessibilityLabel={`Dismiss: ${suggestion.title}`} onPress={() => void decide("dismiss")} />
        </Row>
      )}

      {!pending && (
        <Row>
          <T variant="small" weight="semibold" color={suggestion.status === "accepted" ? colors.ok : colors.inkSoft} testID="suggestion-outcome">
            {outcomeText(suggestion)}
          </T>
          {suggestion.kind === "track" && suggestion.status === "accepted" && suggestion.result?.track_id != null && (
            <LinkText variant="small" label="Open the track" onPress={() => router.navigate(`/tracks/${suggestion.result!.track_id}`)} />
          )}
          {suggestion.kind === "goal" && suggestion.status === "accepted" && suggestion.result?.core_memory_id != null && (
            <LinkText variant="small" label="Open the core memory" onPress={() => router.navigate(`/memories/${suggestion.result!.core_memory_id}`)} />
          )}
          {/* An answer has already been acted on (names merged, a reminder set again), so it cannot be taken back here. */}
          {suggestion.status !== "withdrawn" && !(asksSomething && suggestion.status === "accepted") && (
            <LinkText variant="small" label="Undo" accessibilityLabel={`Undo the decision on: ${suggestion.title}`} onPress={() => void decide("reopen")} />
          )}
        </Row>
      )}

      {problem && (
        <T variant="small" weight="semibold" color={colors.alert} accessibilityRole="alert">
          {problem}
        </T>
      )}
    </View>
  );
  return offer ? <Card>{block}</Card> : block;
}

const PART_CHOICES: { value: PartOfDay | "none"; label: string }[] = [
  { value: "morning", label: PART_NAMES.morning },
  { value: "afternoon", label: PART_NAMES.afternoon },
  { value: "evening", label: PART_NAMES.evening },
  { value: "none", label: "Any time" },
];

interface EditProps {
  suggestion: Suggestion;
  busy: boolean;
  onAccept(changes: SuggestionProposal): void;
  onCancel(): void;
}

/** The fields a suggestion of this kind proposes, open for changing before you accept it. */
function EditProposal({ suggestion, busy, onAccept, onCancel }: EditProps) {
  const { kind, proposal } = suggestion;
  const reminder = splitMoment(proposal.remind_at);
  const [title, setTitle] = useState(proposal.title ?? suggestion.title);
  const [dueOn, setDueOn] = useState<string | null>(proposal.due_on ?? null);
  const [date, setDate] = useState<string | null>(kind === "reminder" ? (reminder.date ?? today()) : (proposal.date ?? today()));
  const [time, setTime] = useState<string | null>(kind === "reminder" ? reminder.time : (proposal.start_time ?? null));
  const [endTime, setEndTime] = useState<string | null>(proposal.end_time ?? null);
  const [part, setPart] = useState<PartOfDay | "none">(proposal.part_of_day ?? "none");
  const [firstStep, setFirstStep] = useState(proposal.first_step ?? "");

  const ready = title.trim() !== "" && (kind !== "reminder" || (!!date && !!time)) && (kind !== "schedule_block" || !!date);

  function accept() {
    const changes: SuggestionProposal = { title: title.trim() };
    if (kind === "task") changes.due_on = dueOn;
    if (kind === "reminder" && date && time) changes.remind_at = joinMoment(date, time);
    if (kind === "schedule_block") {
      changes.date = date;
      changes.start_time = time;
      changes.end_time = time ? endTime : null;
      changes.part_of_day = time || part === "none" ? null : part;
    }
    if (kind === "goal") changes.first_step = firstStep.trim() || null;
    onAccept(changes);
  }

  return (
    <View style={{ gap: 14 }}>
      <Field label="What" value={title} onChangeText={setTitle} />
      {kind === "task" && <DateInput label="Due" value={dueOn} onChange={setDueOn} optional />}
      {kind === "reminder" && (
        <Row style={{ alignItems: "flex-start" }}>
          <DateInput label="Day" value={date} onChange={setDate} />
          <TimeInput label="Time" value={time} onChange={setTime} />
        </Row>
      )}
      {kind === "schedule_block" && (
        <>
          <Row style={{ alignItems: "flex-start" }}>
            <DateInput label="Day" value={date} onChange={setDate} />
            <TimeInput label="Starts" value={time} onChange={setTime} optional />
            {time && <TimeInput label="Ends" value={endTime} onChange={setEndTime} optional />}
          </Row>
          {!time && <Choices label="Part of the day" options={PART_CHOICES} value={part} onChange={setPart} />}
        </>
      )}
      {kind === "goal" && <Field label="A first small step" value={firstStep} onChangeText={setFirstStep} />}
      <Row>
        <Button label="Accept with these changes" disabled={busy || !ready} onPress={accept} />
        <Button quiet label="Cancel" onPress={onCancel} />
      </Row>
    </View>
  );
}
