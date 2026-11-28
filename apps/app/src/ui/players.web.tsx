import { useImperativeHandle, useRef } from "react";
import type { PlayerProps } from "./players.types";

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
