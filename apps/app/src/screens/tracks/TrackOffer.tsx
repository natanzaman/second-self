import type { Suggestion, SuggestionProposal, Track, TrackGroup, TrackOfferKind } from "@second-self/shared";
import { TRACK_OFFER_KINDS } from "@second-self/shared/values";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { api } from "../../lib/api";
import { offerChanges, offerHeadline, offerShape, offerState, offerStateFromTrack, problemShown, type OfferState } from "../../lib/trackOffer";
import { SHAPE_NAMES } from "../../lib/tracks";
import { useTheme } from "../../theme";
import { Button, Field, LinkText, Row } from "../../ui/controls";
import { TimeInput } from "../../ui/pickers";
import { T } from "../../ui/Text";
import { Chip, GroupChips, WeekdayPicker } from "./parts";

interface Props {
  suggestion: Suggestion;
  busy: boolean;
  /** "Start tracking", with the whole shape as it now stands. */
  onAccept(changes: SuggestionProposal): void;
  /** "Not now". */
  onDismiss(): void;
}

/**
 * The offer to start a track, under the words it came from: the proposed title
 * and shape, and what can be changed before starting it (the shape, its days
 * or count a week, a group and a nudge). Nothing is made until "Start tracking".
 * An offer accepted and then undone already has its track: the card starts from
 * that track, and its shape can no longer change here (the journal refuses it).
 */
export function TrackOffer({ suggestion, busy, onAccept, onDismiss }: Props) {
  const { colors } = useTheme();
  const [state, setState] = useState<OfferState>(() => offerState(suggestion.proposal, suggestion.title));
  const [groups, setGroups] = useState<TrackGroup[]>([]);
  const [open, setOpen] = useState<"title" | "group" | "nudge" | null>(null);
  const change = (next: Partial<OfferState>) => setState((current) => ({ ...current, ...next }));
  const madeBefore = suggestion.result?.track_id ?? null;
  const locked = madeBefore !== null;

  useEffect(() => {
    if (madeBefore === null) return;
    api<{ track: Track }>(`/api/tracks/${madeBefore}`)
      .then(({ track }) => setState(offerStateFromTrack(track)))
      .catch(() => undefined);
  }, [madeBefore]);

  useEffect(() => {
    api<{ groups: TrackGroup[] }>("/api/track-groups")
      .then((result) => setGroups(result.groups))
      .catch(() => undefined);
  }, []);

  const problem = problemShown(state);
  const groupName = groups.find((group) => group.id === state.group)?.name ?? "None";
  const nudgeable = state.kind !== "avoid";

  return (
    <View testID="track-offer" style={{ gap: 12 }}>
      <View>
        <T variant="lead" weight="medium">
          Want to start tracking this?
        </T>
        <T variant="lead" weight="medium" testID="suggestion-title">
          {offerHeadline(state)}
        </T>
      </View>

      {locked ? (
        <T variant="small" soft testID="track-offer-shape-locked">
          {offerShape(state)}. You started this before, so its shape stays as it was made; change it on the track's page.
        </T>
      ) : (
        <>
      <View accessibilityRole="radiogroup" accessibilityLabel="Shape" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {(TRACK_OFFER_KINDS as readonly TrackOfferKind[]).map((kind) => (
          <Chip key={kind} label={SHAPE_NAMES[kind]} selected={state.kind === kind} onPress={() => change({ kind })} />
        ))}
      </View>

      {state.kind === "weekly" && (
        <View style={{ gap: 8 }}>
          {state.byDays ? (
            <WeekdayPicker compact days={state.days} onChange={(days) => change({ days })} />
          ) : (
            <View accessibilityRole="radiogroup" accessibilityLabel="How many days a week" style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
              {[1, 2, 3, 4, 5, 6, 7].map((number) => (
                <Chip key={number} label={String(number)} accessibilityLabel={`${number} a week`} selected={state.times === number} onPress={() => change({ times: number })} />
              ))}
            </View>
          )}
          <T variant="small" soft>
            or{" "}
            <LinkText variant="small" label={state.byDays ? `any ${state.times} days a week` : "on set days"} onPress={() => change({ byDays: !state.byDays })} />
          </T>
        </View>
      )}

        </>
      )}

      <View style={{ borderTopWidth: 1, borderColor: colors.line, paddingTop: 10, gap: 10 }}>
        <Row style={{ columnGap: 16, rowGap: 4 }}>
          <T variant="small" soft>
            Group:{" "}
            <LinkText variant="small" label={groupName} accessibilityLabel={`Group: ${groupName}. Change it`} onPress={() => setOpen(open === "group" ? null : "group")} />
          </T>
          {nudgeable && (
            <T variant="small" soft>
              Nudge:{" "}
              <LinkText variant="small" label={state.nudge ?? "none"} accessibilityLabel={`Nudge: ${state.nudge ?? "none"}. Change it`} onPress={() => setOpen(open === "nudge" ? null : "nudge")} />
            </T>
          )}
          <LinkText variant="small" soft label="Rename" accessibilityLabel="Change what it's called" onPress={() => setOpen(open === "title" ? null : "title")} />
        </Row>

        {open === "group" && <GroupChips label="Group" groups={groups} value={state.group} onChange={(group) => change({ group })} noneLabel="None" />}
        {open === "nudge" && nudgeable && (
          <View style={{ gap: 6 }}>
            <TimeInput label="Nudge at" value={state.nudge} onChange={(nudge) => change({ nudge })} optional />
            <T variant="small" soft>
              {state.nudge ? `${state.kind === "weekly" ? "On the days it's due" : "Each day"} at ${state.nudge}, unless it's already kept.` : "No nudge."}
            </T>
          </View>
        )}
        {open === "title" && <Field label="What" value={state.title} onChangeText={(title) => change({ title })} />}
      </View>

      <Row>
        <Button label="Start tracking" accessibilityLabel={`Start tracking: ${suggestion.title}`} disabled={busy || !!problem} onPress={() => onAccept(offerChanges(state))} />
        <Button quiet label="Not now" accessibilityLabel={`Not now: ${suggestion.title}`} disabled={busy} onPress={onDismiss} />
      </Row>
      {problem && (
        <T variant="small" soft>
          {problem}
        </T>
      )}
    </View>
  );
}
