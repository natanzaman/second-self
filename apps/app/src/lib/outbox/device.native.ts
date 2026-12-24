import type { UploadRequest, UploadResponse } from "@second-self/shared";
import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import * as Network from "expo-network";
import { AppState } from "react-native";
import { absoluteUrl, api, ApiError, OfflineError } from "../api";
import {
  captureFile,
  EXTENSIONS,
  FOLDER,
  INDEX,
  INDEX_NEXT,
  INDEX_PREVIOUS,
  pickIndex,
  RECORDING_FOLDERS,
  recoverOrphans,
  samePath,
  serializeIndex,
  stillToDelete,
  UNREADABLE,
  type CopyRead,
  type IndexState,
  type StoredFile,
} from "./recovery";
import type { NewInput, OutboxDevice, OutboxInput } from "./types";

// The phone's side of the outbox. Media files live in the app's documents
// directory (not the cache, which iOS may empty), and a small index file beside
// them lists the items. Paths are stored relative to the documents directory,
// because iOS moves the app's container between launches and updates.

function folder(): Directory {
  const directory = new Directory(Paths.document, FOLDER);
  if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
  return directory;
}

/** The file an input's bytes are in, if it has any. */
export function inputFile(input: OutboxInput): File | null {
  return input.path ? new File(Paths.document, input.path) : null;
}

// The index is small, so it is held in memory and rewritten whole. Every change
// goes through one queue so two writers can never interleave.
let state: IndexState | null = null;
let loading: Promise<IndexState> | null = null;
let queue: Promise<unknown> = Promise.resolve();

/** The outbox could not be read this time (see load). Nothing was written. */
class NotReadable extends Error {
  constructor() {
    super("The captures waiting on this phone cannot be read yet. Unlock the phone or try again in a moment.");
  }
}

// What a copy of the index holds. The folder listing says whether it is there:
// `exists` alone also reads false for a file iOS will not let us read yet.
async function readCopy(name: string, present: Set<string>): Promise<CopyRead> {
  if (!present.has(name)) return null;
  try {
    const file = new File(folder(), name);
    return file.exists ? await file.text() : UNREADABLE;
  } catch {
    return UNREADABLE;
  }
}

// Loaded once per launch, and only from copies that could be read. A damaged
// index (read, but cut short) falls back to an older copy, and every capture
// file on the phone that no copy lists is listed again (see recovery.ts).
// When a copy it needs, or the outbox folder, cannot be read at all (a passing
// I/O error, or iOS file protection before the first unlock), nothing is
// known: the load fails, nothing is written or moved, and the next access
// tries again.
function load(): Promise<IndexState> {
  if (state) return Promise.resolve(state);
  loading ??= (async () => {
    const { files, complete } = storedFiles();
    const present = new Set(files.filter((file) => file.path.startsWith(`${FOLDER}/`)).map((file) => file.path.slice(FOLDER.length + 1)));
    const picked = pickIndex({
      current: await readCopy(INDEX, present),
      next: await readCopy(INDEX_NEXT, present),
      previous: await readCopy(INDEX_PREVIOUS, present),
    });
    if (!picked) throw new NotReadable();

    let items = picked.items;
    let deleted = picked.deleted;
    let dirty = picked.damaged;
    // Both steps below need every folder's listing: with one missing, a file
    // still to delete would look gone and a listed one would look orphaned.
    if (complete) {
      const remaining = stillToDelete(picked.deleted, files).filter((path) => !deleteFile(path));
      dirty ||= remaining.length !== deleted.length;
      deleted = remaining;
      // Also checked when the index read well: a crash between keeping a file
      // and listing it leaves a capture that only this finds. Files meant to
      // be deleted (picked.deleted, including those just deleted) never return.
      const recovered = recoverOrphans(items, files, () => Crypto.randomUUID(), picked.deleted);
      if (recovered.length > 0) {
        items = [...items, ...recovered];
        dirty = true;
      }
    }
    const loaded = { items, deleted };
    if (dirty) await writeIndex(loaded);
    state = loaded;
    return loaded;
  })().finally(() => {
    loading = null;
  });
  return loading;
}

/**
 * Every file in the outbox and recording folders, relative to the documents.
 * The outbox folder must list, or nothing about the outbox is known. A
 * recording folder that does not list only makes the result incomplete.
 */
function storedFiles(): { files: StoredFile[]; complete: boolean } {
  const files: StoredFile[] = [];
  let complete = true;
  for (const name of [FOLDER, ...RECORDING_FOLDERS]) {
    try {
      const directory = name === FOLDER ? folder() : new Directory(Paths.document, name);
      if (!directory.exists) continue;
      for (const entry of directory.list()) {
        if (!(entry instanceof File)) continue;
        // A file with no readable time is dated now rather than skipped.
        files.push({ path: `${name}/${entry.name}`, modifiedMs: entry.modificationTime ?? Date.now(), size: entry.size });
      }
    } catch {
      if (name === FOLDER) throw new NotReadable();
      complete = false;
    }
  }
  return { files, complete };
}

/** Deletes a stored file. False when it could not be, so it is kept on the list to delete. */
function deleteFile(path: string): boolean {
  try {
    new File(Paths.document, path).delete();
    return true;
  } catch {
    // Also false for a file that is already gone: the next launch's listing
    // shows that, and takes it off the list.
    return false;
  }
}

// Crash-safe replace. The new index is written whole to a separate file
// first. The current index is then moved aside as the previous copy, and the
// new one moved into its place. A move with overwrite deletes the target
// before moving (expo-file-system 58 on iOS), so nothing is ever moved over
// the only good copy: at each step index.json, index.next.json or
// index.prev.json is complete, and load() picks whichever is.
async function writeIndex(current: IndexState): Promise<void> {
  const next = new File(folder(), INDEX_NEXT);
  if (next.exists) next.delete();
  next.create();
  await next.write(serializeIndex(current));
  const index = new File(folder(), INDEX);
  if (index.exists) index.moveSync(new File(folder(), INDEX_PREVIOUS), { overwrite: true });
  next.moveSync(new File(folder(), INDEX));
}

// A change waits briefly for an outbox that cannot be read yet, then fails
// without touching any file. Failing is the safe choice: queuing the change in
// memory would lose it if the app died before the outbox could be read, while
// a failed change leaves every capture where it was. Typed text stays in the
// composer and its saved draft; a photo or film already copied into the
// outbox folder is found by the orphan scan on a later load; a recording does
// not start, and says so.
async function loaded(): Promise<IndexState> {
  for (const wait of [0, 300, 1000]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      return await load();
    } catch (error) {
      if (!(error instanceof NotReadable)) throw error;
    }
  }
  throw new NotReadable();
}

function change<T>(action: (current: IndexState) => T): Promise<T> {
  const run = queue.then(async () => {
    const current = await loaded();
    const result = action(current);
    await writeIndex(current);
    return result;
  });
  queue = run.catch(() => undefined);
  return run;
}

/** Whether a file's folder lists it. Throws when the folder itself cannot be read. */
function isListed(file: File): boolean {
  try {
    return file.parentDirectory.list().some((entry) => samePath(entry.name) === samePath(file.name));
  } catch {
    throw new NotReadable();
  }
}

function extensionFor(input: NewInput): string {
  const fromName = input.name?.match(/\.[A-Za-z0-9]{1,5}$/)?.[0];
  return (fromName ?? EXTENSIONS[(input.mime ?? "").split(";")[0]] ?? "").toLowerCase();
}

export const device: OutboxDevice = {
  async list() {
    await queue;
    return [...(await load()).items];
  },

  async get(id) {
    await queue;
    return (await load()).items.find((item) => item.id === id);
  },

  async put(item) {
    await change(({ items }) => {
      const index = items.findIndex((existing) => existing.id === item.id);
      if (index >= 0) items[index] = item;
      else items.push(item);
    });
  },

  // The files go first and the index after, so a crash in between leaves at
  // worst a listed item whose files are gone: sending drops an input with no
  // file, and an item with nothing left is removed. A file that cannot be
  // deleted goes on the index's list to delete, so the orphan scan never
  // brings a sent or discarded capture back, and the delete is retried on the
  // next launch.
  async remove(id) {
    await change((current) => {
      const index = current.items.findIndex((item) => item.id === id);
      if (index < 0) return;
      for (const input of current.items[index].inputs) {
        if (input.path && !deleteFile(input.path)) current.deleted.push(input.path);
      }
      current.items.splice(index, 1);
    });
  },

  // Copies a picked or captured file into the outbox folder, so it no longer
  // depends on the cache or on the app that provided it.
  async keep(itemId: string, index: number, input: NewInput): Promise<Partial<OutboxInput>> {
    if (!input.uri) return {};
    const name = `${itemId}-${index}${extensionFor(input)}`;
    const target = new File(folder(), name);
    if (target.exists) target.delete();
    await new File(input.uri).copy(target);
    return { path: `${FOLDER}/${name}` };
  },

  async upload(item, index, onProgress) {
    const input = item.inputs[index];
    const file = inputFile(input);
    if (!file) return null;
    const exists = file.exists;
    const found = captureFile({ listed: exists || isListed(file), exists, size: file.size });
    if (found === "unreadable") throw new NotReadable();
    if (found === "empty") return null;

    const request: UploadRequest = {
      blob: {
        filename: input.name ?? file.name,
        byte_size: file.size,
        content_type: (input.mime ?? file.type ?? "application/octet-stream").split(";")[0],
      },
    };
    const upload = await api<UploadResponse>("/api/uploads", { method: "POST", body: request });

    // The native upload keeps going if the app is put in the background part-way.
    const result = await file
      .upload(absoluteUrl(upload.direct_upload.url), {
        httpMethod: "PUT",
        headers: upload.direct_upload.headers,
        sessionType: "background",
        onProgress: ({ bytesSent, totalBytes }) => totalBytes > 0 && onProgress(bytesSent / totalBytes),
      })
      .catch(() => {
        // It fails the same way for a lost connection and for a file it could not open.
        throw file.exists ? new OfflineError() : new NotReadable();
      });
    if (result.status === 401) throw new ApiError(401, "signed_out", "Sign in to continue.");
    if (result.status < 200 || result.status >= 300) throw new ApiError(result.status, "upload", "The upload did not finish.");
    return upload.signed_id;
  },

  watch(retry) {
    const appState = AppState.addEventListener("change", (state) => state === "active" && retry());
    const network = Network.addNetworkStateListener((state) => state.isConnected && retry());
    return () => {
      appState.remove();
      network.remove();
    };
  },

  newId: () => Crypto.randomUUID(),
};
