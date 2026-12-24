import { useEffect, useImperativeHandle, useMemo, useRef } from "react";
import type { PlayerProps, TrackEvents, TrackPlayer } from "./players.types";

export type { PlayerHandle } from "./players.types";

// In the browser the built-in players do everything needed, controls included.

function useSeek(ref: PlayerProps["ref"]) {
  const element = useRef<HTMLMediaElement | null>(null);
  useImperativeHandle(ref, () => ({
    seek(ms: number) {
      if (!element.current) return;
      element.current.currentTime = ms / 1000;
      void element.current.play().catch(() => undefined);
    },
  }));
  return element;
}

export function AudioPlayer({ url, ref }: PlayerProps) {
  const element = useSeek(ref);
  return <audio ref={element as React.RefObject<HTMLAudioElement | null>} controls preload="metadata" src={url} style={{ width: "100%", marginBottom: 16 }} />;
}

export function VideoPlayer({ url, ref }: PlayerProps) {
  const element = useSeek(ref);
  return (
    <video
      ref={element as React.RefObject<HTMLVideoElement | null>}
      controls
      playsInline
      preload="metadata"
      src={url}
      style={{ width: "100%", maxHeight: "60vh", borderRadius: 8, background: "#000", marginBottom: 16 }}
    />
  );
}

/** Plays one recording after another with no controls of its own; the screen draws them. */
export function useTrackPlayer(events: TrackEvents): TrackPlayer {
  const latest = useRef(events);
  useEffect(() => {
    latest.current = events;
  });

  const { player, release } = useMemo(() => {
    const audio = typeof Audio === "undefined" ? null : new Audio();
    // Whether it should be playing: a pause we asked for is not news.
    let wanted = false;

    const start = () => {
      wanted = true;
      audio?.play().catch((error: unknown) => {
        // The browser wants a press first. Other refusals come as an error event, or mean another recording took its place.
        if (error instanceof DOMException && error.name === "NotAllowedError" && wanted) {
          wanted = false;
          latest.current.onStopped();
        }
      });
    };

    const listeners: [string, () => void][] = [
      ["timeupdate", () => wanted && latest.current.onTime(audio!.currentTime * 1000)],
      ["durationchange", () => Number.isFinite(audio!.duration) && audio!.duration > 0 && latest.current.onLength(audio!.duration * 1000)],
      [
        "ended",
        () => {
          if (!wanted || !audio!.ended) return;
          wanted = false;
          latest.current.onEnded();
        },
      ],
      [
        "pause",
        () => {
          // Reaching the end pauses too, just before it says it has ended.
          if (!wanted || !audio!.paused || audio!.ended) return;
          wanted = false;
          latest.current.onStopped();
        },
      ],
      ["error", () => audio!.hasAttribute("src") && latest.current.onProblem()],
    ];
    for (const [name, listener] of listeners) audio?.addEventListener(name, listener);

    const player: TrackPlayer = {
      load(url, { at, rate }) {
        if (!audio) return;
        audio.src = url;
        audio.defaultPlaybackRate = rate;
        audio.playbackRate = rate;
        // Before anything has loaded this is where it will start.
        if (at > 0) audio.currentTime = at / 1000;
        start();
      },
      play: start,
      pause() {
        wanted = false;
        audio?.pause();
      },
      seek(ms) {
        if (audio) audio.currentTime = ms / 1000;
      },
      setRate(rate) {
        if (!audio) return;
        audio.defaultPlaybackRate = rate;
        audio.playbackRate = rate;
      },
      stop() {
        wanted = false;
        if (!audio) return;
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      },
    };
    return { player, release: player.stop };
  }, []);

  useEffect(() => release, [release]);
  return player;
}
