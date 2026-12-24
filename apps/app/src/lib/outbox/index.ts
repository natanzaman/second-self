import type { CreateEntryRequest, Entry, EntryResponse, InputRequest } from "@second-self/shared";
import { api, ApiError, canSend, loadSession, OfflineError } from "../api";
import { device } from "./device";
import type { NewInput, OutboxInput, OutboxItem } from "./types";

export type { NewInput, OutboxInput, OutboxItem, OutboxState } from "./types";

// The capture outbox. Everything you capture is written to this device first
// and only then sent. A recording is saved here while it is still running, so
// a locked screen, a dead battery or no signal never loses it: whatever was
// captured is sent the next time the app can reach the server. Each item
// carries a client id, so a retry never creates a duplicate.

// --- change notifications ---------------------------------------------------

const listeners = new Set<() => void>();

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed() {
  listeners.forEach((listener) => listener());
}

// --- items ------------------------------------------------------------------

export function newId(): string {
  return device.newId();
}

export async function list(): Promise<OutboxItem[]> {
  const items = await device.list();
  return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function put(item: OutboxItem): Promise<void> {
  await device.put(item);
  changed();
}

// A patch reads an item and writes it back, so patches and removals take turns:
// otherwise a late progress report could put back an item just thrown away.
let turn: Promise<unknown> = Promise.resolve();

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = turn.then(work);
  turn = run.catch(() => undefined);
  return run;
}

async function patch(id: string, changes: Partial<OutboxItem>): Promise<OutboxItem | undefined> {
  const next = await inTurn(async () => {
    const current = await device.get(id);
    if (!current) return undefined;
    const updated = { ...current, ...changes };
    await device.put(updated);
    return updated;
  });
  if (next) changed();
  return next;
}

export async function remove(id: string): Promise<void> {
  await inTurn(() => device.remove(id));
  changed();
}

/** Queue something that is already complete: typed text, or files you picked. */
export async function enqueue(item: Omit<OutboxItem, "state" | "createdAt" | "inputs">, inputs: NewInput[]): Promise<OutboxItem> {
  const kept: OutboxInput[] = [];
  for (const [index, input] of inputs.entries()) {
    const { blob: _blob, uri: _uri, ...meta } = input;
    const stored = input.blob || input.uri ? await device.keep(item.id, index, input) : {};
    kept.push({ ...meta, ...stored });
  }
  const record: OutboxItem = { ...item, createdAt: new Date().toISOString(), state: "waiting", inputs: kept };
  await put(record);
  void flush();
  return record;
}

/**
 * A recording has finished: mark it complete and send it. One that lost part
 * of itself passes state "failed" and an error, so it is kept and shown first.
 */
export async function finishRecording(id: string, changes: Partial<OutboxItem>): Promise<void> {
  try {
    await patch(id, { state: "waiting", ...changes });
  } finally {
    markRecording(id, false);
  }
  void flush();
}

// --- sending ----------------------------------------------------------------

let flushing = false;
const saved = new Set<(entry: Entry, item: OutboxItem) => void>();
const activeRecordings = new Set<string>();

export function onEntrySaved(listener: (entry: Entry, item: OutboxItem) => void): () => void {
  saved.add(listener);
  return () => saved.delete(listener);
}

export function markRecording(id: string, active: boolean) {
  if (active) activeRecordings.add(id);
  else activeRecordings.delete(id);
}

/** Send everything that is waiting. Safe to call at any time, from anywhere. */
export async function flush(options: { includeFailed?: boolean } = {}): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    // Nothing can be saved without a live session. When the app was opened with
    // no connection it has none yet, so get one before sending anything.
    if (!canSend() && !(await refreshSession())) return;

    for (const item of await list()) {
      // A recording still marked as running when the app starts was interrupted:
      // what was captured before the interruption is intact, so send it.
      if (item.state === "recording") {
        if (activeRecordings.has(item.id) || (await device.recordingElsewhere?.(item.id))) continue;
        await patch(item.id, { state: "waiting" });
      }
      if (item.state === "failed" && !options.includeFailed) continue;

      let result = await send(item.id);
      // The session went stale under us: it has been refreshed, so try once more.
      if (result === "stale") result = await send(item.id);
      // If the server cannot be reached there is no point trying the rest now.
      // An item that only has trouble of its own must not hold up the others.
      if (result === "unreachable") break;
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
    return canSend();
  } catch {
    return false;
  }
}

async function send(id: string): Promise<"sent" | "refused" | "unreachable" | "stale" | "later"> {
  let item = await patch(id, { state: "sending", error: undefined, progress: 0 });
  if (!item) return "sent";

  try {
    const inputs: InputRequest[] = [];
    for (const [index, input] of item.inputs.entries()) {
      const clientUid = `${item.id}:${index}`;
      if (input.kind === "text") {
        inputs.push({ kind: "text", text: input.text, client_uid: clientUid });
        continue;
      }
      let signedId = input.signedId;
      if (!signedId) {
        const count = item.inputs.length;
        const uploaded = await device.upload(item, index, (fraction) => void patch(id, { progress: (index + fraction) / count }));
        if (!uploaded) continue; // nothing was captured for this input
        signedId = uploaded;
        const updated: OutboxInput[] = item.inputs.map((existing, i) => (i === index ? { ...existing, signedId } : existing));
        item = await patch(id, { inputs: updated });
        if (!item) return "sent"; // thrown away while it was uploading
      }
      inputs.push({
        kind: input.kind,
        signed_id: signedId,
        duration_ms: input.durationMs === undefined ? undefined : Math.round(input.durationMs),
        client_uid: clientUid,
      });
    }

    if (inputs.length === 0) {
      await remove(id);
      return "sent";
    }

    // Thrown away since: what the owner discarded is never posted.
    if (!(await inTurn(() => device.get(id)))) return "sent";

    const response = item.entryId
      ? await api<EntryResponse>(`/api/entries/${item.entryId}/inputs`, {
          method: "POST",
          body: { ...inputs[0], client_uid: item.id } satisfies InputRequest,
        })
      : await api<EntryResponse>("/api/entries", {
          method: "POST",
          body: {
            client_uid: item.id,
            kind: item.kind,
            origin: item.origin,
            occurred_on: item.occurredOn,
            occurred_at: item.occurredAt,
            inputs,
          } satisfies CreateEntryRequest,
        });

    // Something else answered in the journal's place (a Wi-Fi sign-in page, a
    // proxy): nothing says the entry was saved, so the item stays.
    if (typeof response.entry?.id !== "number") throw new OfflineError();

    const sent = item;
    await remove(id);
    saved.forEach((listener) => listener(response.entry, sent));
    return "sent";
  } catch (error) {
    // A stale session is not a refusal of the entry: refresh it and say so.
    if (error instanceof ApiError && error.code === "csrf") {
      await patch(id, { state: "waiting", error: undefined, progress: undefined });
      return (await refreshSession()) ? "stale" : "unreachable";
    }
    // Unreachable or signed out: keep waiting and try again later. So does a
    // file storage would not take ("upload"): the next try gets a fresh link.
    // Anything else is a real refusal, shown so you can decide what to do with it.
    const temporary = !(error instanceof ApiError) || error.status === 401 || error.status >= 500 || error.code === "upload";
    await patch(id, {
      state: temporary ? "waiting" : "failed",
      error: error instanceof Error ? error.message : "Could not be sent.",
      progress: undefined,
    });
    if (error instanceof OfflineError || (error instanceof ApiError && error.status === 401)) return "unreachable";
    return temporary ? "later" : "refused";
  }
}

/** Try again whenever there is a fresh chance of reaching the server. */
export function startOutbox(): () => void {
  const retry = () => void flush();
  const unwatch = device.watch(retry);
  const timer = setInterval(retry, 30_000);
  retry();
  return () => {
    unwatch();
    clearInterval(timer);
  };
}
