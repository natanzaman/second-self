import type { ImportNote, ImportSource } from "@second-self/shared";

// What the parsers hand to the import job. They read one entry at a time and
// touch no database.

export interface ParsedMedia {
  kind: "audio" | "image" | "video";
  /** The file's name in the zip: a key for copyOut, never a path on this disk. */
  zipPath: string;
  filename: string;
  contentType: string;
  byteSize: number;
  durationMs: number | null;
}

export interface ParsedEntry {
  /** "dayone:<uuid>" or "applejournal:<sha256>" */
  uid: string;
  occurredOn: string;
  occurredAt: string | null;
  /** May be "", when the entry is only media. */
  body: string;
  title: string | null;
  media: ParsedMedia[];
  /** The original record, safe to store as JSON. */
  source: Record<string, unknown>;
  place: string | null;
  tags: string[];
  starred: boolean;
  leftOut: { name: string; why: string }[];
}

export type Parsed = { entry: ParsedEntry } | { skipped: ImportNote };

export interface OpenExport {
  source: ImportSource;
  entries(): AsyncGenerator<Parsed>;
  copyOut(zipPath: string, target: string, signal?: AbortSignal): Promise<number>;
  close(): Promise<void>;
}

/** The message is a sentence shown to the owner. It never holds journal text, and so no file names either: Apple's carry titles. */
export class ImportError extends Error {}

/** The most one file may hold: storage takes no larger one. */
export const MAX_FILE_BYTES = 4 * 1024 ** 3;

const TYPES: Record<string, [ParsedMedia["kind"], string]> = {
  jpg: ["image", "image/jpeg"],
  jpeg: ["image", "image/jpeg"],
  png: ["image", "image/png"],
  gif: ["image", "image/gif"],
  webp: ["image", "image/webp"],
  heic: ["image", "image/heic"],
  heif: ["image", "image/heif"],
  avif: ["image", "image/avif"],
  tif: ["image", "image/tiff"],
  tiff: ["image", "image/tiff"],
  bmp: ["image", "image/bmp"],
  mov: ["video", "video/quicktime"],
  mp4: ["video", "video/mp4"],
  m4v: ["video", "video/x-m4v"],
  "3gp": ["video", "video/3gpp"],
  webm: ["video", "video/webm"],
  m4a: ["audio", "audio/mp4"],
  aac: ["audio", "audio/aac"],
  mp3: ["audio", "audio/mpeg"],
  wav: ["audio", "audio/wav"],
  caf: ["audio", "audio/x-caf"],
  aif: ["audio", "audio/aiff"],
  aiff: ["audio", "audio/aiff"],
  amr: ["audio", "audio/amr"],
  flac: ["audio", "audio/flac"],
  ogg: ["audio", "audio/ogg"],
  opus: ["audio", "audio/ogg"],
};

export function extensionOf(name: string): string {
  return /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1]?.toLowerCase() ?? "";
}

export function mediaType(name: string): { kind: ParsedMedia["kind"]; contentType: string } | null {
  const found = Object.hasOwn(TYPES, extensionOf(name)) ? TYPES[extensionOf(name)] : undefined;
  return found ? { kind: found[0], contentType: found[1] } : null;
}

/** Why a file that is in the zip cannot come in, or null when it can. */
export function unusable(file: { size: number; name: string }): string | null {
  if (!mediaType(file.name)) return "This kind of file cannot come in";
  if (file.size === 0) return "The file is empty";
  if (file.size > MAX_FILE_BYTES) return "The file is larger than 4 GB";
  return null;
}

/** Postgres stores neither NUL nor half a surrogate pair. */
export function cleanText(text: string): string {
  return text.replaceAll("\u0000", "").toWellFormed();
}

/** A copy of a parsed JSON value that Postgres can store. Throws when it is nested absurdly deep. */
export function cleanJson(value: unknown, depth = 0): unknown {
  if (depth > 100) throw new Error("nested too deep");
  if (typeof value === "string") return cleanText(value);
  if (Array.isArray(value)) return value.map((one) => cleanJson(one, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, one]) => [cleanText(key), cleanJson(one, depth + 1)]));
  return value;
}

/** The first words of a text, on one line, at most 80 characters. */
export function firstWords(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= 80 ? line : `${line.slice(0, 79).replace(/[\ud800-\udbff]$/, "").trimEnd()}…`;
}

/** Just the name, whatever folders or odd characters came with it. */
export function plainName(name: string): string {
  const base = cleanText(name).split(/[\\/]/).pop() ?? "";
  return base.replace(/[\u0001-\u001f\u007f]/g, "").trim().slice(-200).toWellFormed();
}
