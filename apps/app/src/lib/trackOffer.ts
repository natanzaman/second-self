import type { SuggestionProposal, Track, TrackOfferKind } from "@second-self/shared";
import { shapeText } from "./tracks";

// The inbox's offer to start a track ("Want to start tracking this?"): what the
// card holds while you change it, the changes it sends with "Start tracking",
// and the lines it says. Pure, so it is checked without a phone or a browser
// (test/trackOffer.test.ts).

export interface OfferState {
  title: string;
  kind: TrackOfferKind;
  /** Certain days: set days of the week (true) or a number of days a week (false). */
  byDays: boolean;
  /** ISO weekdays, 1 Monday .. 7 Sunday. */
  days: number[];
  times: number;
  group: number | null;
  /** "HH:MM", or null for no nudge. An avoid track is never nudged. */
  nudge: string | null;
}

/** The offer as the journal proposed it. */
export function offerState(proposal: SuggestionProposal, title: string): OfferState {
  const kind = proposal.track_kind ?? "daily";
  return {
    title: proposal.title ?? title,
    kind,
    byDays: kind === "weekly" ? proposal.times_per_week == null : true,
    days: proposal.days_of_week?.length ? [...proposal.days_of_week].sort((a, b) => a - b) : [1, 3, 5],
    times: proposal.times_per_week ?? 3,
    group: proposal.group_id ?? null,
    nudge: proposal.nudge_time ?? null,
  };
}

/**
 * An offer accepted, undone and shown again: it starts from the track made the
 * first time (kept, archived), whose title, group and nudge can still change.
 * Its shape was set when it was made, so the card shows it without controls.
 */
export function offerStateFromTrack(track: Track): OfferState {
  const kind: TrackOfferKind = track.kind === "weekly" || track.kind === "avoid" ? track.kind : "daily";
  return {
    title: track.title,
    kind,
    byDays: kind === "weekly" ? track.times_per_week == null : true,
    days: track.days_of_week?.length ? [...track.days_of_week].sort((a, b) => a - b) : [1, 3, 5],
    times: track.times_per_week ?? 3,
    group: track.group_id,
    nudge: track.nudge_time,
  };
}

/** The whole shape, as accepting sends it. The journal keeps only what differs from its proposal. */
export function offerChanges(state: OfferState): SuggestionProposal {
  const weekly = state.kind === "weekly";
  return {
    title: state.title.trim(),
    track_kind: state.kind,
    days_of_week: weekly && state.byDays ? [...state.days].sort((a, b) => a - b) : null,
    times_per_week: weekly && !state.byDays ? state.times : null,
    group_id: state.group,
    nudge_time: state.kind === "avoid" ? null : state.nudge,
  };
}

/** What is still missing before it can be started, or null. */
export function offerProblem(state: OfferState): string | null {
  if (!state.title.trim()) return "Say what to track.";
  if (state.kind === "weekly" && state.byDays && state.days.length === 0) return "Choose at least one day.";
  return null;
}

/** The line under the buttons when "Start tracking" is off: any problem, a blank title included. */
export function problemShown(state: OfferState): string | null {
  return offerProblem(state);
}

/** "Every day", "Mon, Thu", "3 times a week", "Stop doing". */
export function offerShape(state: Pick<OfferState, "kind" | "byDays" | "days" | "times">): string {
  return shapeText({
    kind: state.kind,
    days_of_week: state.kind === "weekly" && state.byDays ? (state.days as never) : null,
    times_per_week: state.kind === "weekly" && !state.byDays ? state.times : null,
    target_per_day: null,
    unit: null,
  });
}

/** The offer in a line: "Read 10 pages, every day", "Stop doing: Scrolling after midnight". */
export function offerHeadline(state: OfferState): string {
  const title = state.title.trim();
  if (state.kind === "avoid") return `Stop doing: ${title}`;
  const shape = offerShape(state);
  return `${title}, ${/^(Every|Weekdays|Weekends|Once|Twice)/.test(shape) ? shape.charAt(0).toLowerCase() + shape.slice(1) : shape}`;
}

/** The proposal in a short line, for wherever the offer is shown without its controls. */
export function offerText(proposal: SuggestionProposal): string {
  const state = offerState(proposal, proposal.title ?? "");
  const shape = offerShape(state);
  return state.kind !== "avoid" && state.nudge ? `${shape}, nudged at ${state.nudge}` : shape;
}
