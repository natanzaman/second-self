import type { UploadRequest, UploadResponse } from "@second-self/shared";
import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import * as Network from "expo-network";
import { AppState } from "react-native";
import { absoluteUrl, api, ApiError } from "../api";
import type { NewInput, OutboxDevice, OutboxInput, OutboxItem } from "./types";

// The phone's side of the outbox. Media files live in the app's documents
// directory (not the cache, which iOS may empty), and a small index file beside
// them lists the items. Paths are stored relative to the documents directory,
// because iOS moves the app's container between launches and updates.

const FOLDER = "outbox";

const EXTENSIONS: Record<string, string> = {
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

function folder(): Directory {
  const directory = new Directory(Paths.document, FOLDER);
  if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
  return directory;
}

function indexFile(): File {
  return new File(folder(), "index.json");
}

/** The file an input's bytes are in, if it has any. */
export function inputFile(input: OutboxInput): File | null {
  return input.path ? new File(Paths.document, input.path) : null;
}

// The index is small, so it is held in memory and rewritten whole. Every change
// goes through one queue so two writers can never interleave.
let cache: OutboxItem[] | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function load(): Promise<OutboxItem[]> {
  if (cache) return cache;
  const file = indexFile();
  try {
    cache = file.exists ? (JSON.parse(await file.text()) as OutboxItem[]) : [];
  } catch {
    // An unreadable index is treated as empty rather than blocking capture.
    // The media files themselves stay where they are.
    cache = [];
  }
  return cache;
}

function change<T>(action: (items: OutboxItem[]) => T): Promise<T> {
  const run = queue.then(async () => {
    const items = await load();
    const result = action(items);
    const file = indexFile();
    if (!file.exists) file.create({ intermediates: true, overwrite: true });
    await file.write(JSON.stringify(items));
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
