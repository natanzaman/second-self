import type { InputKind } from "@second-self/shared";
import { ENTRY_KIND_FOR_INPUT } from "@second-self/shared/values";
import { toISODate } from "../dates";
import type { OutboxInput, OutboxItem } from "./types";

// Pure decisions behind the phone's outbox index, kept apart from the file
// system so they can be tested without a phone. The rule they serve: a
// capture that is on the phone is never treated as gone. A damaged index falls
// back to an older copy, and any capture file no copy lists is listed again.

/** The outbox folder, relative to the app's documents. */
export const FOLDER = "outbox";

/**
 * The index and its two safety copies. A change is written whole to `next`,
 * the current index is kept as `previous`, and only then does `next` become
 * the index. At every moment at least one of them is complete.
 */
export const INDEX = "index.json";
export const INDEX_NEXT = "index.next.json";
export const INDEX_PREVIOUS = "index.prev.json";
export const INDEX_FILES = [INDEX, INDEX_NEXT, INDEX_PREVIOUS] as const;

/**
 * Where the voice recorder (expo-audio) writes when told to use the documents
 * folder: "ExpoAudio" on iOS, "Audio" on Android. Recordings are not copied
 * into the outbox folder, so they are looked for here too.
 */
export const RECORDING_FOLDERS = ["ExpoAudio", "Audio"] as const;

/** File extensions for the media types the outbox stores. */
export const EXTENSIONS: Record<string, string> = {
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/m4a": ".m4a",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/x-caf": ".caf",
  "audio/webm": ".webm",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/heic": ".heic",
};

// The reverse, for files found without an index. The first type listed for an
// extension wins (".m4a" is "audio/mp4", ".mp4" is a video).
const TYPES: Record<string, string> = {};
for (const [mime, extension] of Object.entries(EXTENSIONS)) TYPES[extension] ??= mime;
TYPES[".jpeg"] = "image/jpeg";

/**
 * What the index holds: the items, and the files that were meant to be
 * deleted but could not be yet. The second list keeps the orphan scan from
 * bringing a sent or discarded capture back, and the deletes are retried.
 */
export interface IndexState {
  items: OutboxItem[];
  deleted: string[];
}

export function serializeIndex(state: IndexState): string {
  return JSON.stringify(state);
}

/** One copy of the index, or null when it is missing, cut short or not an index. */
export function parseIndex(text: string | null | undefined): IndexState | null {
  if (!text) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  // The first form of the index was the bare list of items.
  const state = Array.isArray(value) ? { items: value, deleted: [] } : (value as Partial<Record<keyof IndexState, unknown>> | null);
  if (!state || typeof state !== "object" || !Array.isArray(state.items) || !Array.isArray(state.deleted)) return null;
  const whole =
    state.items.every(
      (item) => item && typeof item === "object" && typeof item.id === "string" && typeof item.createdAt === "string" && Array.isArray(item.inputs),
    ) && state.deleted.every((path) => typeof path === "string");
  return whole ? { items: state.items as OutboxItem[], deleted: state.deleted as string[] } : null;
}

/**
 * A copy that is there but could not be read: a passing I/O error, or iOS file
 * protection before the phone is first unlocked. Unlike a copy that was read
 * and is damaged, it says nothing about what the outbox holds.
 */
export const UNREADABLE = Symbol("unreadable");
export type CopyRead = string | null | typeof UNREADABLE;

/**
 * Chooses the copy to trust: the index, else the finished new copy (a swap
 * cut off before the index was back), else the previous one. `damaged` means
 * something was there but the index itself did not read, so the files on the
 * phone should be checked for captures that no copy lists.
 *
 * Returns null when a copy it would need could not be read: then nothing is
 * known, and the caller must neither use an empty outbox nor write any copy
 * until a later attempt reads it.
 */
export function pickIndex(copies: { current: CopyRead; next: CopyRead; previous: CopyRead }): (IndexState & { damaged: boolean }) | null {
  const order: CopyRead[] = [copies.current, copies.next, copies.previous];
  for (const copy of order) {
    if (copy === UNREADABLE) return null;
    const state = parseIndex(copy);
    if (state) return { ...state, damaged: copy !== copies.current };
  }
  const damaged = order.some((copy) => copy !== null);
  return { items: [], deleted: [], damaged };
}

/** A file found on the phone: its path relative to the documents folder. */
export interface StoredFile {
  path: string;
  /** Milliseconds since the epoch. */
  modifiedMs: number;
  size: number;
}

/**
 * Lists again every capture file that no item lists. Files are grouped back
 * into the items they were kept for, by the names the outbox gives them
 * (`outbox/<item id>-<input number><ext>`, recordings `ExpoAudio/<item id>.m4a`).
 * Each comes back as a new entry, waiting to be sent, dated from the file.
 */
/** The files still waiting to be deleted: those that are still on the phone. */
export function stillToDelete(deleted: string[], files: StoredFile[]): string[] {
  const present = new Set(files.map((file) => samePath(file.path)));
  return deleted.filter((path) => present.has(samePath(path)));
}

export function recoverOrphans(items: OutboxItem[], files: StoredFile[], newId: () => string, deleted: string[] = []): OutboxItem[] {
  const listed = new Set(items.flatMap((item) => item.inputs.flatMap((input) => (input.path ? [samePath(input.path)] : []))));
  for (const path of deleted) listed.add(samePath(path));
  const taken = new Set(items.map((item) => item.id));
  // File names an item lists, by item id: the same name under the same id is
  // that item's file whatever folder spelling the index used.
  const names = new Map(items.map((item) => [item.id, new Set(item.inputs.map((input) => baseName(input.path)))]));
  const groups = new Map<string, { id: string; parts: { order: number; file: StoredFile }[] }>();

  for (const file of files) {
    if (listed.has(samePath(file.path)) || isIndexFile(file.path)) continue;
    // An empty file holds no capture: sending it would upload nothing.
    if (file.size === 0) continue;
    const named = nameOf(file.path);
    if (named && names.get(named.id)?.has(baseName(file.path))) continue;
    // A file whose id is already an item's id was not part of that item as
    // listed; it gets an id of its own rather than being merged into it.
    const key = named && !taken.has(named.id) ? named.id : `?${file.path}`;
    const group = groups.get(key) ?? { id: key.startsWith("?") ? newId() : key, parts: [] };
    group.parts.push({ order: named?.order ?? 0, file });
    groups.set(key, group);
  }

  return [...groups.values()].map(({ id, parts }) => {
    parts.sort((a, b) => a.order - b.order);
    const inputs = parts.map(({ file }) => inputFor(file));
    const time = new Date(Math.min(...parts.map(({ file }) => file.modifiedMs)));
    return {
      id,
      createdAt: time.toISOString(),
      state: "waiting",
      kind: ENTRY_KIND_FOR_INPUT[inputs[0].kind],
      // Whether it was captured live or picked from the library is not in the
      // file. "live" is the default the capture screens use.
      origin: "live",
      // The entry's own date is lost with the index; the file's time is the
      // closest record of when it was captured. No entryId: an item that was
      // adding to an existing entry comes back as a new entry instead.
      occurredOn: toISODate(time),
      occurredAt: time.toISOString(),
      inputs,
    } satisfies OutboxItem;
  });
}

/**
 * What an item's file is good for when it is time to send it. Only "empty" may
 * be treated as nothing captured. A file its folder lists but that does not
 * read as existing is one iOS will not let us read yet: it is waited for.
 */
export function captureFile(file: { listed: boolean; exists: boolean; size: number }): "ready" | "empty" | "unreadable" {
  if (!file.exists) return file.listed ? "unreadable" : "empty";
  return file.size > 0 ? "ready" : "empty";
}

/** A path as compared: no leading slashes, no URL escapes. */
export function samePath(path: string): string {
  let plain = path.replace(/^\/+/, "");
  try {
    plain = decodeURIComponent(plain);
  } catch {
    // Not escaped after all.
  }
  return plain;
}

function baseName(path: string | undefined): string {
  return path ? (samePath(path).split("/").pop() ?? "") : "";
}

function isIndexFile(path: string): boolean {
  return (INDEX_FILES as readonly string[]).some((name) => path === `${FOLDER}/${name}`);
}

/** The item id and input number a stored file's name carries, if it has one. */
function nameOf(path: string): { id: string; order: number } | null {
  const [folder, name, ...rest] = path.split("/");
  if (!name || rest.length) return null;
  if (folder === FOLDER) {
    const match = name.match(/^(.+)-(\d+)(\.[A-Za-z0-9]{1,5})?$/);
    return match ? { id: match[1], order: Number(match[2]) } : null;
  }
  if ((RECORDING_FOLDERS as readonly string[]).includes(folder)) {
    const match = name.match(/^([^.]+)(\.[A-Za-z0-9]{1,5})?$/);
    return match ? { id: match[1], order: 0 } : null;
  }
  return null;
}

function inputFor(file: StoredFile): OutboxInput {
  const name = file.path.split("/").pop() ?? file.path;
  const extension = name.match(/\.[A-Za-z0-9]{1,5}$/)?.[0]?.toLowerCase() ?? "";
  const mime = TYPES[extension];
  // A type that cannot be told from the name is sent as audio, the most common
  // capture. If the server refuses it, the item is shown as failed with the
  // file still kept, never dropped.
  const kind: InputKind = mime?.startsWith("image/") ? "image" : mime?.startsWith("video/") ? "video" : "audio";
  return { kind, ...(mime ? { mime } : {}), name, path: file.path };
}
