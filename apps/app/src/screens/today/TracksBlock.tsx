import type { Track, TrackList } from "@second-self/shared";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, View } from "react-native";
import { api } from "../../lib/api";
import { amountText, keptToday, numberText, runDays, sections, standingText, tally, todayAmount } from "../../lib/tracks";
import { useForeground } from "../../lib/useForeground";
import { useTheme } from "../../theme";
import { LinkText } from "../../ui/controls";
import { Pop } from "../../ui/Pop";
import { useGo } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { Check, Problem, SectionLabel } from "../tracks/parts";
import { replaced, useMarks } from "../tracks/useMarks";

/**
 * Today's tracks on Today, each ticked in one tap (a counted one is filled to
 * its amount; exact amounts are on the Tracks tab). An avoid track takes a
 * slip instead. Nothing shows when no track asks anything of today.
 */
export function TracksBlock() {
  const go = useGo();
  const [tracks, setTracks] = useState<Track[] | null>(null);

  // Tracks are extra here: if they cannot be read, Today shows without them.
  const load = useCallback(() => {
    api<TrackList>("/api/tracks")
      .then((list) => setTracks(list.tracks))
      .catch(() => undefined);
  }, []);
  useFocusEffect(load);
  // Back from the background (or a hidden browser tab): today may be another day.
  useForeground(load);

  const { mark, busy, problems } = useMarks(
    useCallback((track: Track) => setTracks((current) => current && replaced(current, track)), []),
    load,
  );

  const due = tracks ? sections(tracks, null).today : [];
  if (due.length === 0) return null;
  const { kept, due: count } = tally(due);
  const problem = due.map((track) => problems[track.id]).find(Boolean) ?? null;

  return (
    <View testID="today-tracks" accessibilityLabel="Tracks" style={{ marginTop: 20 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" }}>
        <SectionLabel style={{ marginTop: 0 }}>{`Tracks · ${kept} of ${count}`}</SectionLabel>
        <LinkText variant="small" soft label="All tracks" onPress={() => go("/tracks")} />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {due.map((track) => (
          <Tile key={track.id} track={track} busy={!!busy[track.id]} onMark={(body) => void mark(track, body)} />
        ))}
      </View>
      <Problem text={problem} />
    </View>
  );
}

function Tile({ track, busy, onMark }: { track: Track; busy: boolean; onMark(body: { state: "kept" | "slipped" | null }): void }) {
  const { colors, radius } = useTheme();
  const stats = track.stats;
  const avoid = stats.kind === "avoid";
  const kept = keptToday(track);
  const slipped = avoid && stats.today_state === "slipped";
  const amount = todayAmount(track);
  const sub = slipped
    ? "Slipped today"
    : track.target_per_day !== null && !kept
      ? `${numberText(amount ?? 0)} of ${amountText(track.target_per_day, track.unit)}`
      : avoid
        ? runDays(stats.current_run)
        : standingText(track);

  const tile = {
    flexBasis: "47%" as const,
    flexGrow: 1,
    minHeight: 56,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: Math.min(radius.card, 18),
    borderWidth: kept ? 0 : 1,
    borderColor: colors.line,
    backgroundColor: kept ? colors.paperRaised : "transparent",
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 10,
  };
  const words = (
    <View style={{ flex: 1, gap: 2 }}>
      <T variant="small" weight="medium" style={{ fontSize: 14 }}>
        {track.title}
      </T>
      {track.cue && <T variant="small" soft testID="track-cue" numberOfLines={2} style={{ fontSize: 12, lineHeight: 16 }}>{track.cue}</T>}
      <T variant="small" color={kept ? colors.ok : colors.inkSoft} style={{ fontSize: 11, lineHeight: 15 }}>
        {sub}
      </T>
    </View>
  );

  if (avoid) {
    return (
      <View testID="today-track" style={tile}>
        {words}
        <LinkText
          variant="small"
          soft
          label={slipped ? "Undo" : "Slipped"}
          accessibilityLabel={slipped ? `Undo the slip: ${track.title}` : `Slipped today: ${track.title}`}
          onPress={() => !busy && onMark({ state: slipped ? null : "slipped" })}
        />
      </View>
    );
  }
  return (
    <Pressable
      testID="today-track"
      accessibilityRole="checkbox"
      accessibilityState={{ checked: kept, disabled: busy }}
      aria-checked={kept}
      accessibilityLabel={kept ? `Kept today, undo: ${track.title}` : `Mark kept today: ${track.title}`}
      disabled={busy}
      onPress={() => onMark({ state: kept ? null : "kept" })}
      style={({ pressed }) => [tile, { opacity: pressed ? 0.8 : 1 }]}
    >
      <Pop signal={kept} style={{ width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: kept ? colors.ok : "transparent", borderWidth: kept ? 0 : 1.5, borderColor: colors.inkSoft }}>
        {kept && <Check color={colors.paper} size={14} />}
      </Pop>
      {words}
    </Pressable>
  );
}
