import { DirectUpload } from "@rails/activestorage";
import { api, ApiError, csrf, loadSession } from "./api";
import type { Entry, EntryKind, InputKind } from "../types";

// The capture outbox. Everything you capture is written to this device first
// (IndexedDB) and only then sent. A recording is saved here in pieces while it
// is still running, so a locked screen, a dead battery or no signal never
// loses it: whatever was captured is sent the next time the app can reach the
// server. Each item carries a client id, so a retry never creates a duplicate.

export type OutboxState = "recording" | "waiting" | "sending" | "failed";

export interface OutboxInput {
  kind: InputKind;
  text?: string;
  mime?: string;
  name?: string;
  durationMs?: number;
  signedId?: string; // set once the file is in storage, so a retry skips the upload
}

export interface OutboxItem {
  id: string;
  createdAt: string;
  state: OutboxState;
  error?: string;
  progress?: number;
  entryId?: number; // set when this adds to an existing session
  kind: EntryKind;
  origin: "live" | "imported";
  occurredOn: string;
  occurredAt?: string;
  inputs: OutboxInput[];
}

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

async function store(name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return (await db()).transaction(name, mode).objectStore(name);
}

// --- change notifications ---------------------------------------------------

const listeners = new Set<() => void>();

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed() {
  listeners.forEach((listener) => listener());
}

// --- items and their bytes ---------------------------------------------------

export function newId(): string {
  return crypto.randomUUID();
}

export async function list(): Promise<OutboxItem[]> {
  const items = await done<OutboxItem[]>((await store(ITEMS, "readonly")).getAll());
  return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function put(item: OutboxItem): Promise<void> {
  await done((await store(ITEMS, "readwrite")).put(item));
  changed();
}

async function patch(id: string, changes: Partial<OutboxItem>): Promise<OutboxItem | undefined> {
  const items = await store(ITEMS, "readwrite");
  const current = await done<OutboxItem | undefined>(items.get(id));
  if (!current) return undefined;
  const next = { ...current, ...changes };
  await done(items.put(next));
  changed();
  return next;
}

export async function appendChunk(itemId: string, input: number, seq: number, blob: Blob): Promise<void> {
  // Stored as bytes: every browser keeps an ArrayBuffer in IndexedDB reliably.
  const bytes = await blob.arrayBuffer();
  await done((await store(CHUNKS, "readwrite")).put({ itemId, input, seq, bytes }));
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

export async function remove(id: string): Promise<void> {
  const database = await db();
  const tx = database.transaction([ITEMS, CHUNKS], "readwrite");
  tx.objectStore(ITEMS).delete(id);
  const index = tx.objectStore(CHUNKS).index("item");
  const keys = await done(index.getAllKeys(id));
  keys.forEach((key) => tx.objectStore(CHUNKS).delete(key));
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  changed();
}

/** Queue something that is already complete: typed text, or files you picked. */
export async function enqueue(
  item: Omit<OutboxItem, "state" | "createdAt" | "inputs">,
  inputs: (OutboxInput & { file?: Blob })[],
): Promise<OutboxItem> {
  const record: OutboxItem = {
    ...item,
    createdAt: new Date().toISOString(),
    state: "waiting",
    inputs: inputs.map(({ file: _file, ...meta }) => meta),
  };
  for (const [index, input] of inputs.entries()) {
    if (input.file) await appendChunk(record.id, index, 0, input.file);
  }
  await put(record);
  void flush();
  return record;
}

/** A recording has finished: mark it complete and send it. */
export async function finishRecording(id: string, changes: Partial<OutboxItem>): Promise<void> {
  await patch(id, { ...changes, state: "waiting" });
  void flush();
}

// --- sending -------------------------------------------------------------------

let flushing = false;
const created = new Set<(entry: Entry, item: OutboxItem) => void>();

export function onEntrySaved(listener: (entry: Entry, item: OutboxItem) => void): () => void {
  created.add(listener);
  return () => created.delete(listener);
}

/** Send everything that is waiting. Safe to call at any time, from anywhere. */
export async function flush(options: { includeFailed?: boolean } = {}): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    // Nothing can be saved without a live session. When the app was opened with
    // no connection it has none yet, so get one before sending anything.
    if (!csrf() && !(await refreshSession())) return;

    for (const item of await list()) {
      // A recording still marked as running when the app starts was interrupted:
      // what was captured before the interruption is intact, so send it.
      if (item.state === "recording") {
        if (activeRecordings.has(item.id)) continue;
        await patch(item.id, { state: "waiting" });
      }
      if (item.state === "failed" && !options.includeFailed) continue;

      let result = await send(item.id);
      // The session went stale under us: it has been refreshed, so try once more.
      if (result === "stale") result = await send(item.id);
      // If the server cannot be reached there is no point trying the rest now.
      if (result === "unreachable" || result === "stale") break;
    }
  } catch {
    // The device's own storage misbehaved; the next attempt starts clean.
  } finally {
    flushing = false;
  }
}

async function refreshSession(): Promise<boolean> {
  try {
    await loadSession();
    return !!csrf();
  } catch {
    return false;
  }
}

const activeRecordings = new Set<string>();

export function markRecording(id: string, active: boolean) {
  if (active) activeRecordings.add(id);
  else activeRecordings.delete(id);
}

async function send(id: string): Promise<"sent" | "refused" | "unreachable" | "stale"> {
  let item = await patch(id, { state: "sending", error: undefined, progress: 0 });
  if (!item) return "sent";

  try {
    const inputs = [];
    for (const [index, input] of item.inputs.entries()) {
      if (input.kind === "text") {
        inputs.push({ kind: "text", text: input.text, client_uid: `${item.id}:${index}` });
        continue;
      }
      let signedId = input.signedId;
      if (!signedId) {
        const file = await readFile(item, index);
        if (!file || file.size === 0) continue; // nothing was captured for this input
        signedId = await upload(file, (fraction) => {
          void patch(id, { progress: (index + fraction) / item!.inputs.length });
        });
        const updated: OutboxInput[] = item.inputs.map((existing, i) => (i === index ? { ...existing, signedId } : existing));
        item = (await patch(id, { inputs: updated })) ?? item;
      }
      inputs.push({ kind: input.kind, signed_id: signedId, duration_ms: input.durationMs, client_uid: `${item.id}:${index}` });
    }

    if (inputs.length === 0) {
      await remove(id);
      return "sent";
    }

    const response = item.entryId
      ? await api<{ entry: Entry }>(`/api/entries/${item.entryId}/inputs`, {
          method: "POST",
          body: { ...inputs[0], client_uid: item.id },
        })
      : await api<{ entry: Entry }>("/api/entries", {
          method: "POST",
          body: {
            client_uid: item.id,
            kind: item.kind,
            origin: item.origin,
            occurred_on: item.occurredOn,
            occurred_at: item.occurredAt,
            inputs,
          },
        });

    await remove(id);
    created.forEach((listener) => listener(response.entry, item!));
    return "sent";
  } catch (error) {
    // A stale session is not a refusal of the entry: refresh it and say so.
    if (error instanceof ApiError && error.code === "csrf") {
      await patch(id, { state: "waiting", error: undefined, progress: undefined });
      return (await refreshSession()) ? "stale" : "unreachable";
    }
    // Unreachable or signed out: keep waiting and try again later. Anything
    // else is a real refusal, shown so you can decide what to do with it.
    const temporary = !(error instanceof ApiError) || error.status === 401 || error.status >= 500;
    await patch(id, {
      state: temporary ? "waiting" : "failed",
      error: error instanceof Error ? error.message : "Could not be sent.",
      progress: undefined,
    });
    return temporary ? "unreachable" : "refused";
  }
}

function upload(file: File, onProgress: (fraction: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const direct = new DirectUpload(
      file,
      "/api/uploads",
      {
        directUploadWillStoreFileWithXHR(xhr: XMLHttpRequest) {
          xhr.upload.addEventListener("progress", (event) => {
            if (event.lengthComputable) onProgress(event.loaded / event.total);
          });
        },
      },
      { "X-CSRF-Token": csrf() },
    );
    direct.create((error, blob) => {
      if (blob && !error) resolve(blob.signed_id);
      // The upload library reports only a status code; 403 here is a stale session.
      else if (/Status: 403/.test(String(error))) reject(new ApiError(403, "csrf", "Your session has gone stale."));
      else reject(new Error("The upload did not finish."));
    });
  });
}

/** Try again whenever there is a fresh chance of reaching the server. */
export function startOutbox(): () => void {
  const retry = () => void flush();
  const visible = () => document.visibilityState === "visible" && retry();
  window.addEventListener("online", retry);
  document.addEventListener("visibilitychange", visible);
  const timer = window.setInterval(retry, 30_000);
  retry();
  return () => {
    window.removeEventListener("online", retry);
    document.removeEventListener("visibilitychange", visible);
    window.clearInterval(timer);
  };
}
