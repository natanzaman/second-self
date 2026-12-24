import type { Listen } from "@second-self/shared";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect } from "react";
import { Pressable, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { dayAndMonth, duration, weekday } from "../../lib/dates";
import { currentPassage, needsMore } from "../../lib/listen";
import { useTheme } from "../../theme";
import { Button, Choices, LinkText, Notice } from "../../ui/controls";
import { T } from "../../ui/Text";
import { SeekLine } from "./SeekLine";
import { useListening } from "./useListening";

const RATES = ["1", "1.25", "1.5", "2"] as const;

interface Props {
  /** Every page so far. */
  list: Listen;
  /** Why the next page is not here, when it could not be fetched. */
  stuck: string | null;
  /** The microphone is in use: nothing is played over it. */
  recording: boolean;
  onMore(): void;
  onPlayed(): void;
}

/** One recording at a time, the next by itself, with the words as they are said. */
export function Player({ list, stuck, recording, onMore, onPlayed }: Props) {
  const { colors } = useTheme();
  const router = useRouter();
  const { now, length: heard, rate, problem, ...player } = useListening(list.items, list.count);
  const item = list.items[now.index];
  const length = heard ?? item?.duration_ms ?? null;
  const { leave } = player;

  useFocusEffect(useCallback(() => leave, [leave]));
  useEffect(() => {
    if (recording) leave();
  }, [recording, leave]);

  const more = needsMore(now.index, list.items.length, list.next_cursor);
  useEffect(() => {
    if (more && !stuck) onMore();
  }, [more, stuck, onMore, list.items.length]);
  useEffect(() => {
    if (now.playing) onPlayed();
  }, [now.playing, onPlayed]);

  const current = item ? currentPassage(item.passages, now.at) : null;
  const last = now.index + 1 >= list.count;

  return (
    <View testID="listen-player" style={{ marginTop: 24 }}>
      <T variant="small" soft testID="listen-place">
        {now.index + 1} of {list.count.toLocaleString()}
      </T>
      {item ? (
        <View accessibilityLiveRegion="polite" style={{ marginTop: 2 }}>
          <T accessibilityRole="header" variant="lead" weight="bold" testID="listen-day">
            {weekday(item.entry.occurred_on)}, {dayAndMonth(item.entry.occurred_on)}
          </T>
          {item.title && (
            <T soft numberOfLines={2} testID="listen-title" style={{ marginTop: 2 }}>
              {item.title}
            </T>
          )}
        </View>
      ) : (
        <T soft style={{ marginTop: 2 }}>
          Fetching the next ones
        </T>
      )}

      <View style={{ marginTop: 18 }}>
        <SeekLine at={now.at} length={length} onSeek={(ms) => player.seek(ms, length)} />
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <T variant="small" soft testID="listen-at">
            {duration(now.at)}
          </T>
          <T variant="small" soft>
            {duration(length)}
          </T>
        </View>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 14, marginTop: 6 }}>
        <Round label="Previous recording" testID="listen-previous" path="M5 5h2.5v14H5zM19 5v14L8.5 12z" disabled={now.index === 0 && now.at === 0} onPress={player.previous} />
        <Round label="Back 15 seconds" testID="listen-back" text="−15" disabled={!item} onPress={() => player.back(length)} />
        <Round
          big
          label={now.playing ? "Pause" : now.over ? "Play again from the first" : "Play"}
          testID="listen-play"
          path={now.playing ? "M6 4h4.5v16H6zM13.5 4H18v16h-4.5z" : "M7 4l13 8-13 8z"}
          disabled={recording || (!item && !now.playing)}
          onPress={now.playing ? player.pause : player.play}
        />
        <Round label="Next recording" testID="listen-next" path="M16.5 5H19v14h-2.5zM5 5v14l10.5-7z" disabled={last} onPress={player.next} />
      </View>

      <View style={{ alignItems: "center", marginTop: 12 }}>
        <Choices small label="Speed" value={String(rate) as (typeof RATES)[number]} onChange={(value) => player.setRate(Number(value))} options={RATES.map((value) => ({ value, label: `${value}×` }))} />
      </View>

      {recording && (
        <Notice style={{ marginTop: 16 }}>
          <T variant="small">You are recording. Listening waits until you stop.</T>
        </Notice>
      )}
      {(problem || (stuck && !item)) && (
        <Notice problem style={{ marginTop: 16 }}>
          <T variant="small">{problem ?? stuck}</T>
          {!problem && <Button quiet label="Try again" onPress={onMore} style={{ marginTop: 10 }} />}
        </Notice>
      )}

      {item && (
        <View style={{ marginTop: 28, gap: 14 }}>
          {item.passages.length === 0 && <T soft>No words yet.</T>}
          {item.passages.map((passage, index) => {
            const start = passage.start_ms;
            const said = index === current;
            return (
              <Pressable
                key={index}
                testID="listen-passage"
                accessibilityRole={start === null ? undefined : "button"}
                accessibilityHint={start === null ? undefined : "Plays from here"}
                accessibilityState={{ selected: said }}
                {...(said ? { "aria-current": "true" } : null)}
                disabled={start === null || recording}
                onPress={() => player.playFrom(start!, length)}
                style={{ paddingLeft: 14, borderLeftWidth: 3, borderColor: said ? colors.ink : "transparent" }}
              >
                {/* With no times nothing can be marked, so all of it reads plainly. */}
                <T variant="reading" color={said || current === null ? colors.ink : colors.inkSoft}>
                  {passage.text}
                </T>
              </Pressable>
            );
          })}
          <LinkText variant="small" label="Open this entry" onPress={() => router.push(`/entries/${item.entry.id}`)} style={{ alignSelf: "flex-start", marginTop: 6 }} />
        </View>
      )}
    </View>
  );
}

interface RoundProps {
  label: string;
  testID: string;
  /** Drawn on a 24 by 24 square. */
  path?: string;
  text?: string;
  big?: boolean;
  disabled?: boolean;
  onPress(): void;
}

function Round({ label, testID, path, text, big, disabled, onPress }: RoundProps) {
  const { colors } = useTheme();
  const across = big ? 76 : 52;
  const color = big ? colors.onAccent : colors.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        width: across,
        height: across,
        borderRadius: across / 2,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: big ? colors.accent : "transparent",
        borderWidth: big ? 0 : 1.5,
        borderColor: colors.line,
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
      })}
    >
      {path ? (
        <Svg width={big ? 32 : 22} height={big ? 32 : 22} viewBox="0 0 24 24">
          <Path d={path} fill={color} />
        </Svg>
      ) : (
        <T variant="small" weight="semibold" color={color}>
          {text}
        </T>
      )}
    </Pressable>
  );
}
