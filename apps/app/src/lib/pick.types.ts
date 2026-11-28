import type { InputKind } from "@second-self/shared";

/** A file you chose, in whichever form the platform hands it over. */
export interface PickedFile {
  name: string;
  mime: string;
  /** When the file was last changed, if the platform says. Used to date imports. */
  lastModified?: number;
  /** Browser: the file itself. */
  blob?: Blob;
  /** Phone: where the file is. */
  uri?: string;
  durationMs?: number;
  /** Reads the file as text (for imported notes). */
  text(): Promise<string>;
}

export function kindOf(file: Pick<PickedFile, "name" | "mime">): InputKind | null {
  if (file.mime.startsWith("text/") || /\.(txt|md|markdown)$/i.test(file.name)) return "text";
  if (file.mime.startsWith("audio/") || /\.(m4a|mp3|wav|ogg|caf|aac)$/i.test(file.name)) return "audio";
  if (file.mime.startsWith("video/") || /\.(mp4|mov|m4v)$/i.test(file.name)) return "video";
  if (file.mime.startsWith("image/") || /\.(jpe?g|png|heic|webp)$/i.test(file.name)) return "image";
  return null;
}
