import type { CreateDecisionRequest, Decision, DecisionResponse, UpdateDecisionRequest } from "@second-self/shared";
import { useState, type ReactNode } from "react";
import { View } from "react-native";
import { api } from "../../lib/api";
import { today } from "../../lib/dates";
import { CONFIDENCE_CHOICES, reviewDay } from "../../lib/decisions";
import { newId } from "../../lib/outbox";
import { saveIds } from "../../lib/saveIds";
import { confirm } from "../../ui/confirm";
import { Button, Choices, Field, Notice, Row } from "../../ui/controls";
import { DateField } from "../../ui/DateField";
import { T } from "../../ui/Text";
import { DayText, pickFor, ReviewPicker, type ReviewPick } from "./ReviewPicker";
import { useSaving } from "./useSaving";

interface Props {
  /** The one being put right; none when making a new one. */
  decision?: Decision;
  onSaved(decision: Decision): void;
  onCancel(): void;
}

const tall = { minHeight: 110, textAlignVertical: "top" } as const;

export function DecisionForm({ decision, onSaved, onCancel }: Props) {
  const [title, setTitle] = useState(decision?.title ?? "");
  const [why, setWhy] = useState(decision?.why ?? "");
  const [expected, setExpected] = useState(decision?.expected ?? "");
  const [confidence, setConfidence] = useState(decision?.confidence == null ? "none" : String(decision.confidence));
  /** Null until a day is picked: a new decision is then dated by the journal's own today. */
  const [decidedOn, setDecidedOn] = useState<string | null>(decision?.decided_on ?? null);
  const [review, setReview] = useState<ReviewPick>(() => (decision ? pickFor(decision.review_on) : { ...pickFor(null), choice: "quarter" }));
  const { busy, problem, setProblem, save } = useSaving();
  const [idFor] = useState(() => saveIds(newId));

  // Once it has been looked at again there is no day left to choose.
  const looked = !!decision && decision.verdict !== null;

  function submit() {
    const reviewOn = reviewDay(review.choice, today(), review.picked);
    if (!looked && reviewOn !== null && reviewOn <= (decidedOn ?? today())) return setProblem("Choose a day to look again that comes after the day you decided.");
    const body = {
      title: title.trim(),
      why: why.trim() ? why : null,
      expected: expected.trim() ? expected : null,
      confidence: confidence === "none" ? null : Number(confidence),
      ...(decidedOn ? { decided_on: decidedOn } : null),
      ...(looked ? null : { review_on: reviewOn }),
    };
    void save(
      () =>
        decision
          ? api<DecisionResponse>(`/api/decisions/${decision.id}`, { method: "PATCH", body: body satisfies UpdateDecisionRequest })
          : api<DecisionResponse>("/api/decisions", { method: "POST", body: { ...body, client_uid: idFor(body) } satisfies CreateDecisionRequest }),
      (response) => onSaved(response.decision),
    );
  }

  async function cancel() {
    const changed = title !== (decision?.title ?? "") || why !== (decision?.why ?? "") || expected !== (decision?.expected ?? "");
    if (!changed || (await confirm("Leave without saving what you wrote?", "Leave"))) onCancel();
  }

  return (
    <View style={{ gap: 22, marginTop: 8 }}>
      <Field label="What you decided" testID="decision-title" value={title} onChangeText={setTitle} maxLength={300} autoFocus={!decision} />
      <Field label="Why" testID="decision-why" value={why} onChangeText={setWhy} maxLength={20_000} multiline inputStyle={tall} />
      <Field label="What you expect to happen" testID="decision-expected" value={expected} onChangeText={setExpected} maxLength={20_000} multiline inputStyle={tall} />
      <Question label="How sure you are">
        <View style={{ marginLeft: -10 }}>
          <Choices small label="How sure you are" options={CONFIDENCE_CHOICES} value={confidence} onChange={setConfidence} />
        </View>
      </Question>
      <Question label="Decided on">
        <DateField value={decidedOn ?? today()} onChange={setDecidedOn} label="The day you decided">
          <DayText day={decidedOn ?? today()} />
        </DateField>
      </Question>
      {!looked && (
        <Question label="Look at it again">
          <ReviewPicker value={review} onChange={setReview} />
        </Question>
      )}
      <T variant="small" soft>
        What you write here can be changed today. After that it stays as it is.
      </T>
      {problem && (
        <Notice problem>
          <T>{problem}</T>
        </Notice>
      )}
      <Row>
        <Button label="Save" testID="decision-save" disabled={busy || !title.trim()} onPress={submit} />
        <Button quiet label="Cancel" disabled={busy} onPress={() => void cancel()} />
      </Row>
    </View>
  );
}

function Question({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <T variant="small" weight="semibold">
        {label}
      </T>
      {children}
    </View>
  );
}
