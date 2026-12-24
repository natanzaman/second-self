import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useVideoPlayer, VideoView } from "expo-video";
import { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { duration } from "../lib/dates";
import { useTheme } from "../theme";
import type { PlayerProps, TrackEvents, TrackPlayer } from "./players.types";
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

/** How far from the place asked for a jump may land; left out, iOS picks any place it finds handy. */
const EXACT_MS = 100;

/** Plays one recording after another with no controls of its own; the screen draws them. */
export function useTrackPlayer(events: TrackEvents): TrackPlayer {
  // The session is kept through the quiet between two recordings, so the phone does not take the app for finished.
  const player = useAudioPlayer(null, { updateInterval: 250, keepAudioSessionActive: true });
  const latest = useRef(events);
  useEffect(() => {
    latest.current = events;
  });
  // What the loaded recording is up to: `from` is where to start once it can be
  // moved in, `wanted` whether it should be playing (a pause we asked for is
  // not news), `begun` whether it has been.
  const track = useRef({ loaded: false, ready: false, from: 0, wanted: false, begun: false, mode: false }).current;

  useEffect(() => {
    const subscription = player.addListener("playbackStatusUpdate", (status) => {
      if (!track.loaded) return;
      if (status.error) {
        track.loaded = false;
        track.wanted = false;
        return latest.current.onProblem();
      }
      if (!status.isLoaded) return;
      if (!track.ready) {
        track.ready = true;
        // Asked for before it had loaded, a jump would be lost.
        if (track.from > 0) void player.seekTo(track.from / 1000, EXACT_MS, EXACT_MS);
      }
      if (status.duration > 0) latest.current.onLength(status.duration * 1000);
      if (!track.wanted) return;
      if (status.didJustFinish) {
        track.wanted = false;
        return latest.current.onEnded();
      }
      if (status.playing) {
        track.begun = true;
        // The first word of where it is can come from before the jump has landed.
        if (track.from > 0 && status.currentTime * 1000 < track.from - 1000) return;
        track.from = 0;
        return latest.current.onTime(status.currentTime * 1000);
      }
      if (track.begun && status.timeControlStatus === "paused" && status.currentTime < status.duration - 0.5) {
        track.wanted = false;
        latest.current.onStopped();
      }
    });
    return () => subscription.remove();
  }, [player, track]);

  const handle = useMemo<TrackPlayer>(() => {
    const start = () => {
      track.wanted = true;
      track.begun = false;
      if (track.mode) return player.play();
      track.mode = true;
      // Heard with the ringer off and with the phone locked, and in place of other sound rather than over it.
      void setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: "doNotMix" })
        .catch(() => undefined)
        .then(() => track.wanted && player.play());
    };
    const pause = () => {
      track.wanted = false;
      player.pause();
    };
    return {
      load(url, { at, rate }) {
        player.pause();
        Object.assign(track, { loaded: true, ready: false, from: at });
        player.replace(url);
        // The pitch is kept per recording, so the speed is set again for each.
        player.setPlaybackRate(rate, "high");
        start();
      },
      play: start,
      pause,
      seek(ms) {
        if (!track.ready) track.from = ms;
        else {
          track.from = 0;
          void player.seekTo(ms / 1000, EXACT_MS, EXACT_MS);
        }
      },
      setRate(rate) {
        player.setPlaybackRate(rate, "high");
      },
      stop() {
        try {
          if (track.loaded || track.wanted) pause();
        } catch {
          // Leaving the screen can let go of the player first, which stops it too.
        }
        track.loaded = false;
        if (!track.mode) return;
        track.mode = false;
        // Back to how the rest of the app plays: only while it is open.
        void setAudioModeAsync({ playsInSilentMode: true }).catch(() => undefined);
      },
    };
  }, [player, track]);

  return handle;
}
