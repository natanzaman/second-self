import { useMediaUrl } from "../../lib/media";

/** A film's opening picture. The browser reads only as much of the file as that takes. */
export function FilmStill({ inputId, onReady, onFail }: { inputId: number; onReady(): void; onFail(): void }) {
  const url = useMediaUrl(inputId);
  if (!url) return null;
  return (
    <video
      // The time in the address makes Safari draw a frame before anything is played.
      src={`${url}#t=0.1`}
      preload="metadata"
      muted
      playsInline
      tabIndex={-1}
      aria-hidden
      onLoadedData={onReady}
      onError={onFail}
      style={{ width: "100%", height: "100%", objectFit: "cover", display: "block", pointerEvents: "none" }}
    />
  );
}
