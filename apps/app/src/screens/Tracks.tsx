import type { Track, TrackGroup, TrackList } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, View } from "react-native";
import { api, OfflineError } from "../lib/api";
import { dayAndMonth, today, weekday } from "../lib/dates";
import { sections, shapeText, tally } from "../lib/tracks";
import { useForeground } from "../lib/useForeground";
import { displayType, size, useTheme } from "../theme";
import { Button, Disclosure, Notice } from "../ui/controls";
import { Screen } from "../ui/Shell";
import { T } from "../ui/Text";
import { GroupManager } from "./tracks/Groups";
import { Chip, GroupChips, RoundButton, SectionLabel } from "./tracks/parts";
import { GoalCard, TrackCard } from "./tracks/TrackCard";
import { replaced, useMarks } from "./tracks/useMarks";

/** The four shapes, one line each: the empty Tracks tab and the form both say them. */
export const SHAPE_LINES = [
  { name: "Every day", line: "Something to do daily: tick it, or count it, like 8 glasses." },
  { name: "Certain days", line: "Set days of the week, or a number of times a week." },
  { name: "Stop doing", line: "Every day counts as kept unless you mark a slip." },
  { name: "Goal", line: "Something longer: steps toward it, and a date if you want one." },
] as const;

/**
 * Things you keep track of over time. Today's first, each marked in one tap;
 * then the rest of the week, the goals, and, folded away, what is paused,
 * done or archived. It shows where things stand; it does not nag.
 */
export function Tracks() {
  const router = useRouter();
  const theme = useTheme();
  const { colors } = theme;
  const [list, setList] = useState<TrackList | null>(null);
  const [group, setGroup] = useState<number | null>(null);
  const [managing, setManaging] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await api<TrackList>("/api/tracks?status=all"));
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof OfflineError ? "No connection. Your tracks will load when you're back online." : "Your tracks couldn't be loaded.");
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  // Back from the background (or a hidden browser tab): today may be another day.
  useForeground(() => void load());

  const reload = useCallback(() => void load(), [load]);
  const { mark, busy, problems } = useMarks(
    useCallback((track: Track) => setList((current) => current && { ...current, tracks: replaced(current.tracks, track) }), []),
    reload,
  );

  function groupsChanged(groups: TrackGroup[]) {
    setList((current) => current && { ...current, groups });
    if (group !== null && !groups.some((item) => item.id === group)) setGroup(null);
    // A deleted group ungroups its tracks: read them again.
    void load();
  }

  const open = (track: Track) => router.navigate(`/tracks/${track.id}`);
  const day = list?.tracks[0]?.stats.today ?? today();
  const parts = list ? sections(list.tracks, group) : null;
  const { kept, due } = tally(parts?.today ?? []);
  const nothing = !!list && list.tracks.length === 0;

  return (
    <Screen>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", gap: 12 }}>
        <View style={{ flex: 1 }}>
          <T variant="small" soft style={{ letterSpacing: 0.4 }}>
            {weekday(day)} {dayAndMonth(day)}
          </T>
          <T accessibilityRole="header" style={[displayType(theme, { fontSize: size.display, lineHeight: size.display + 2, letterSpacing: -0.6 }), { marginTop: 2 }]}>
            Tracks
          </T>
        </View>
        <RoundButton glyph="+" label="Make a track" testID="new-track" onPress={() => router.navigate("/tracks/new")} />
      </View>

      {list && list.tracks.length > 0 && (
        <View style={{ marginTop: 16 }}>
          <GroupChips label="Which group" groups={list.groups} value={group} onChange={setGroup} noneLabel="All">
            <Chip dashed label={list.groups.length ? "Groups…" : "+ Group"} accessibilityLabel="Change your groups" onPress={() => setManaging(!managing)} />
          </GroupChips>
          {managing && <GroupManager groups={list.groups} onChanged={groupsChanged} onClose={() => setManaging(false)} />}
        </View>
      )}

      {problem && (
        <Notice style={{ marginTop: 16 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}

      {nothing && (
        <View testID="tracks-empty" style={{ marginTop: 28, gap: 14 }}>
          <T>Keep track of things over time, in one of four shapes:</T>
          {SHAPE_LINES.map((shape) => (
            <T key={shape.name} soft>
              <T weight="semibold">{shape.name}.</T> {shape.line}
            </T>
          ))}
          <Button label="Make a track" onPress={() => router.navigate("/tracks/new")} style={{ marginTop: 6 }} />
        </View>
      )}

      {parts && (
        <>
          {parts.today.length > 0 && (
            <>
              <SectionLabel>{`Today · ${kept} of ${due} kept`}</SectionLabel>
              <View style={{ gap: 10 }}>
                {parts.today.map((track) => (
                  <TrackCard key={track.id} track={track} markable onOpen={() => open(track)} onMark={(body) => void mark(track, body)} busy={!!busy[track.id]} problem={problems[track.id] ?? null} />
                ))}
              </View>
            </>
          )}
          {parts.later.length > 0 && (
            <>
              <SectionLabel>Not today</SectionLabel>
              <View style={{ gap: 10 }}>
                {parts.later.map((track) => (
                  <TrackCard key={track.id} track={track} markable={false} onOpen={() => open(track)} onMark={() => undefined} busy={false} problem={null} />
                ))}
              </View>
            </>
          )}
          {parts.goals.length > 0 && (
            <>
              <SectionLabel>Goals</SectionLabel>
              <View style={{ gap: 10 }}>
                {parts.goals.map((track) => (
                  <GoalCard key={track.id} track={track} onOpen={() => open(track)} />
                ))}
              </View>
            </>
          )}
          {list && !nothing && group !== null && parts.today.length + parts.later.length + parts.goals.length + parts.resting.length + parts.archived.length === 0 && (
            <T soft style={{ marginTop: 24 }}>
              Nothing in this group yet.
            </T>
          )}
          {(parts.resting.length > 0 || parts.archived.length > 0) && (
            <View style={{ marginTop: 28 }}>
              {parts.resting.length > 0 && (
                <Disclosure title={`Paused and done, ${parts.resting.length}`}>
                  {parts.resting.map((track) => (
                    <QuietRow key={track.id} track={track} onOpen={() => open(track)} />
                  ))}
                </Disclosure>
              )}
              {parts.archived.length > 0 && (
                <Disclosure title={`Archived, ${parts.archived.length}`}>
                  {parts.archived.map((track) => (
                    <QuietRow key={track.id} track={track} onOpen={() => open(track)} />
                  ))}
                </Disclosure>
              )}
              <View style={{ borderTopWidth: 1, borderColor: colors.line }} />
            </View>
          )}
        </>
      )}
    </Screen>
  );
}

const STATUS_WORDS = { active: "Active", paused: "Paused", done: "Done", archived: "Archived" } as const;

function QuietRow({ track, onOpen }: { track: Track; onOpen(): void }) {
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={`Open ${track.title}`} testID="quiet-track" onPress={onOpen} style={({ pressed }) => ({ paddingVertical: 10, opacity: pressed ? 0.7 : 1 })}>
      <T weight="medium">{track.title}</T>
      <T variant="small" soft>
        {STATUS_WORDS[track.status]} · {shapeText(track)}
      </T>
    </Pressable>
  );
}
