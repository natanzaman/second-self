import type { UploadRequest, UploadResponse } from "@second-self/shared";
import { api, ApiError, OfflineError } from "../api";
import type { NewInput, OutboxDevice, OutboxInput, OutboxItem } from "./types";

// The browser's side of the outbox: items and their bytes live in IndexedDB.
// A recording is appended in pieces while it runs (see recorder.web.ts), and
// files shared into the installed app are written here by the service worker,
// which uses the same database and layout (public/sw.js).

const DB_NAME = "second-self-outbox";
const ITEMS = "items";
const CHUNKS = "chunks";

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(ITEMS, { keyPath: "id" });
      const chunks = request.result.createObjectStore(CHUNKS, { keyPath: ["itemId", "input", "seq"] });
      chunks.createIndex("item", "itemId");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Settles with the transaction: a request can succeed and its commit still fail (a full disk). */
function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function store(name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return (await db()).transaction(name, mode).objectStore(name);
}

/** Appends one piece of a running recording. */
export async function appendChunk(itemId: string, input: number, seq: number, blob: Blob): Promise<void> {
  // Stored as bytes: every browser keeps an ArrayBuffer in IndexedDB reliably.
  const bytes = await blob.arrayBuffer();
  const chunks = await store(CHUNKS, "readwrite");
  chunks.put({ itemId, input, seq, bytes });
  await committed(chunks.transaction);
}

async function readFile(item: OutboxItem, input: number): Promise<File | null> {
  const index = (await store(CHUNKS, "readonly")).index("item");
  const rows = await done<{ input: number; seq: number; bytes: ArrayBuffer }[]>(index.getAll(item.id));
  const parts = rows.filter((row) => row.input === input).sort((a, b) => a.seq - b.seq);
  if (parts.length === 0) return null;

  const meta = item.inputs[input];
  const mime = (meta.mime ?? "application/octet-stream").split(";")[0];
  return new File(
    parts.map((part) => part.bytes),
    meta.name ?? `capture-${item.id.slice(0, 8)}`,
    { type: mime },
  );
}

/** The Web Lock a tab holds while it makes a recording (see recorder.web.ts). */
export const recordingLock = (id: string) => `second-self-recording-${id}`;

const STALL_MS = 60_000;

function putBytes(url: string, headers: Record<string, string>, file: File, onProgress: (fraction: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    Object.entries(headers).forEach(([name, value]) => xhr.setRequestHeader(name, value));
    // A connection can hang without ever failing: give up once nothing has moved for a while.
    let stalled: ReturnType<typeof setTimeout>;
    const moving = () => {
      clearTimeout(stalled);
      stalled = setTimeout(() => xhr.abort(), STALL_MS);
    };
    const lost = () => {
      clearTimeout(stalled);
      reject(new OfflineError());
    };
    xhr.upload.addEventListener("progress", (event) => {
      moving();
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    });
    xhr.onload = () => {
      clearTimeout(stalled);
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      // 403 from the journal's own storage endpoint means the session went stale.
      else if (xhr.status === 403) reject(new ApiError(403, "csrf", "Your session has gone stale."));
      else reject(new ApiError(xhr.status, "upload", "The upload did not finish."));
    };
    xhr.onerror = lost;
    xhr.onabort = lost;
    moving();
    xhr.send(file);
  });
}

export const device: OutboxDevice = {
  async list() {
    return done<OutboxItem[]>((await store(ITEMS, "readonly")).getAll());
  },

  async get(id) {
    return done<OutboxItem | undefined>((await store(ITEMS, "readonly")).get(id));
  },

  async put(item) {
    const items = await store(ITEMS, "readwrite");
    items.put(item);
    await committed(items.transaction);
  },

  async remove(id) {
    const database = await db();
    const tx = database.transaction([ITEMS, CHUNKS], "readwrite");
    tx.objectStore(ITEMS).delete(id);
    const keys = await done(tx.objectStore(CHUNKS).index("item").getAllKeys(id));
    keys.forEach((key) => tx.objectStore(CHUNKS).delete(key));
    await committed(tx);
  },

  async keep(itemId: string, index: number, input: NewInput): Promise<Partial<OutboxInput>> {
    if (input.blob) await appendChunk(itemId, index, 0, input.blob);
    return {};
  },

  async upload(item, index, onProgress) {
    const file = await readFile(item, index);
    if (!file || file.size === 0) return null;

    const request: UploadRequest = { blob: { filename: file.name, byte_size: file.size, content_type: file.type || "application/octet-stream" } };
    const upload = await api<UploadResponse>("/api/uploads", { method: "POST", body: request });
    await putBytes(upload.direct_upload.url, upload.direct_upload.headers, file, onProgress);
    return upload.signed_id;
  },

  async recordingElsewhere(id) {
    if (!navigator.locks) return false;
    try {
      const { held } = await navigator.locks.query();
      return !!held?.some((lock) => lock.name === recordingLock(id));
    } catch {
      return true; // unknown this time: leave it for the next attempt
    }
  },

  watch(retry) {
    const visible = () => document.visibilityState === "visible" && retry();
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", visible);
    };
  },

  newId: () => crypto.randomUUID(),
};
