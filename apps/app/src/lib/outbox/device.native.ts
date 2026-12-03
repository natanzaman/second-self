import type { UploadRequest, UploadResponse } from "@second-self/shared";
import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import * as Network from "expo-network";
import { AppState } from "react-native";
import { absoluteUrl, api, ApiError } from "../api";
import { EXTENSIONS, FOLDER, INDEX, INDEX_NEXT, INDEX_PREVIOUS, pickIndex, RECORDING_FOLDERS, recoverOrphans, type StoredFile } from "./recovery";
import type { NewInput, OutboxDevice, OutboxInput, OutboxItem } from "./types";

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
let cache: OutboxItem[] | null = null;
let loading: Promise<OutboxItem[]> | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function readCopy(name: string): Promise<string | null> {
  try {
    const file = new File(folder(), name);
    return file.exists ? await file.text() : null;
  } catch {
    // Unreadable counts as damaged: the next copy is tried instead.
    return "";
  }
}

// Loaded once per launch. A damaged index never reads as an empty outbox: the
// previous copy is used, and every capture file on the phone that no copy
// lists is listed again (see recovery.ts), then the result is saved.
function load(): Promise<OutboxItem[]> {
  if (cache) return Promise.resolve(cache);
  loading ??= (async () => {
    const { items, damaged } = pickIndex({
      current: await readCopy(INDEX),
      next: await readCopy(INDEX_NEXT),
      previous: await readCopy(INDEX_PREVIOUS),
    });
    // Also checked when the index read well: a crash between keeping a file
    // and listing it leaves a capture that only this finds.
    const recovered = recoverOrphans(items, storedFiles(), () => Crypto.randomUUID());
    const loaded = [...items, ...recovered];
    if (damaged || recovered.length > 0) await writeIndex(loaded);
    cache = loaded;
    return loaded;
  })().finally(() => {
    loading = null;
  });
  return loading;
}

/** Every file in the outbox and recording folders, relative to the documents. */
function storedFiles(): StoredFile[] {
  const found: StoredFile[] = [];
  for (const name of [FOLDER, ...RECORDING_FOLDERS]) {
    try {
      const directory = new Directory(Paths.document, name);
      if (!directory.exists) continue;
      for (const entry of directory.list()) {
        if (!(entry instanceof File)) continue;
        // A file with no readable time is dated now rather than skipped.
        found.push({ path: `${name}/${entry.name}`, modifiedMs: entry.modificationTime ?? Date.now(), size: entry.size });
      }
    } catch {
      // A folder that cannot be read is left for the next launch.
    }
  }
  return found;
}

// Crash-safe replace. The new index is written whole to a separate file
// first. The current index is then moved aside as the previous copy, and the
// new one moved into its place. A move with overwrite deletes the target
// before moving (expo-file-system 58 on iOS), so nothing is ever moved over
// the only good copy: at each step index.json, index.next.json or
// index.prev.json is complete, and load() picks whichever is.
async function writeIndex(items: OutboxItem[]): Promise<void> {
  const next = new File(folder(), INDEX_NEXT);
  if (next.exists) next.delete();
  next.create();
  await next.write(JSON.stringify(items));
  const current = new File(folder(), INDEX);
  if (current.exists) current.moveSync(new File(folder(), INDEX_PREVIOUS), { overwrite: true });
  next.moveSync(new File(folder(), INDEX));
}

function change<T>(action: (items: OutboxItem[]) => T): Promise<T> {
  const run = queue.then(async () => {
    const items = await load();
    const result = action(items);
    await writeIndex(items);
    return result;
  });
  queue = run.catch(() => undefined);
  return run;
}

function extensionFor(input: NewInput): string {
  const fromName = input.name?.match(/\.[A-Za-z0-9]{1,5}$/)?.[0];
  return (fromName ?? EXTENSIONS[(input.mime ?? "").split(";")[0]] ?? "").toLowerCase();
}

export const device: OutboxDevice = {
  async list() {
    await queue;
    return [...(await load())];
  },

  async get(id) {
    await queue;
    return (await load()).find((item) => item.id === id);
  },

  async put(item) {
    await change((items) => {
      const index = items.findIndex((existing) => existing.id === item.id);
      if (index >= 0) items[index] = item;
      else items.push(item);
    });
  },

  async remove(id) {
    const removed = await change((items) => {
      const index = items.findIndex((item) => item.id === id);
      return index >= 0 ? items.splice(index, 1)[0] : undefined;
    });
    for (const input of removed?.inputs ?? []) {
      try {
        const file = inputFile(input);
        if (file?.exists) file.delete();
      } catch {
        // A file that is already gone is what we wanted.
      }
    }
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
    if (!file || !file.exists || file.size === 0) return null;

    const request: UploadRequest = {
      blob: {
        filename: input.name ?? file.name,
        byte_size: file.size,
        content_type: (input.mime ?? file.type ?? "application/octet-stream").split(";")[0],
      },
    };
    const upload = await api<UploadResponse>("/api/uploads", { method: "POST", body: request });

    // The native upload keeps going if the app is put in the background part-way.
    const result = await file.upload(absoluteUrl(upload.direct_upload.url), {
      httpMethod: "PUT",
      headers: upload.direct_upload.headers,
      sessionType: "background",
      onProgress: ({ bytesSent, totalBytes }) => totalBytes > 0 && onProgress(bytesSent / totalBytes),
    });
    if (result.status === 401) throw new ApiError(401, "signed_out", "Sign in to continue.");
    if (result.status < 200 || result.status >= 300) throw new Error("The upload did not finish.");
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
