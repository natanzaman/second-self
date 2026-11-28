import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useVideoPlayer, VideoView } from "expo-video";
import { useImperativeHandle, useState } from "react";
import { Pressable, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { duration } from "../lib/dates";
import { useTheme } from "../theme";
import type { PlayerProps } from "./players.types";
import { T } from "./Text";

export type { PlayerHandle } from "./players.types";

/** A plain audio player: play or pause, where you are, and a bar you can tap to jump. */
export function AudioPlayer({ url, ref }: PlayerProps) {
  const { colors } = useTheme();
  const player = useAudioPlayer(url);
  const status = useAudioPlayerStatus(player);
  const [barWidth, setBarWidth] = useState(0);

  useImperativeHandle(ref, () => ({
    seek(ms: number) {
      void player.seekTo(ms / 1000).then(() => player.play());
    },
  }));

  const total = status.duration || 0;
  const fraction = total > 0 ? Math.min(1, status.currentTime / total) : 0;
  const ended = total > 0 && status.currentTime >= total - 0.05;

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8, paddingHorizontal: 12, marginBottom: 16, borderRadius: 32, backgroundColor: colors.paperRaised }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={status.playing ? "Pause" : "Play"}
        hitSlop={8}
        onPress={() => {
          if (status.playing) return player.pause();
          if (ended) void player.seekTo(0).then(() => player.play());
          else player.play();
        }}
        style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: colors.ink }}
      >
        <Svg width={16} height={16} viewBox="0 0 16 16">
          <Path d={status.playing ? "M3 2h4v12H3zM9 2h4v12H9z" : "M4 2l10 6-10 6z"} fill={colors.paper} />
        </Svg>
      </Pressable>
      <T variant="small" soft>
        {duration(status.currentTime * 1000)} / {total > 0 ? duration(total * 1000) : "0:00"}
      </T>
      <Pressable
        accessibilityRole="adjustable"
        accessibilityLabel="Position in the recording"
        onLayout={(event) => setBarWidth(event.nativeEvent.layout.width)}
        onPress={(event) => total > 0 && barWidth > 0 && void player.seekTo((event.nativeEvent.locationX / barWidth) * total)}
        style={{ flex: 1, height: 36, justifyContent: "center" }}
      >
        <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.line, overflow: "hidden" }}>
          <View style={{ width: `${fraction * 100}%`, height: "100%", backgroundColor: colors.ink }} />
        </View>
      </Pressable>
    </View>
  );
}

export function VideoPlayer({ url, ref }: PlayerProps) {
  const player = useVideoPlayer(url);

  useImperativeHandle(ref, () => ({
    seek(ms: number) {
      player.currentTime = ms / 1000;
      player.play();
    },
  }));

  return <VideoView player={player} nativeControls contentFit="contain" style={{ width: "100%", aspectRatio: 3 / 4, maxHeight: 420, borderRadius: 8, backgroundColor: "#000", marginBottom: 16 }} />;
}
