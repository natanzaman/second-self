import type { EntryKind, EntryOrigin, InputKind, ISODate, ISODateTime } from "@second-self/shared";

export type OutboxState = "recording" | "waiting" | "sending" | "failed";

export interface OutboxInput {
  kind: InputKind;
  text?: string;
  mime?: string;
  name?: string;
  durationMs?: number;
  /** Set once the file is in storage, so a retry skips the upload. */
  signedId?: string;
  /** iPhone only: where the bytes are, relative to the app's documents. */
  path?: string;
}

export interface OutboxItem {
  /** Also the idempotency key sent to the API, so a retry never duplicates. */
  id: string;
  createdAt: ISODateTime;
  state: OutboxState;
  error?: string;
  /** 0..1 while sending. */
  progress?: number;
  /** Set when this adds to an existing session. */
  entryId?: number;
  kind: EntryKind;
  origin: EntryOrigin;
  occurredOn: ISODate;
  occurredAt?: ISODateTime;
  inputs: OutboxInput[];
}

/** The bytes of a new input: a Blob in the browser, a file on the phone. */
export interface LocalBytes {
  blob?: Blob;
  uri?: string;
}

export type NewInput = OutboxInput & LocalBytes;

/**
 * What the outbox needs from the device. The browser keeps items and bytes in
 * IndexedDB; the phone keeps an index file and the media files in the app's
 * documents. Everything else about the outbox is the same on both.
 */
export interface OutboxDevice {
  list(): Promise<OutboxItem[]>;
  get(id: string): Promise<OutboxItem | undefined>;
  put(item: OutboxItem): Promise<void>;
  /** Removes an item and its bytes. */
  remove(id: string): Promise<void>;
  /** Stores an input's bytes durably and returns what to remember about them. */
  keep(itemId: string, index: number, input: NewInput): Promise<Partial<OutboxInput>>;
  /**
   * Puts one input's bytes into storage and returns the upload's signed id,
   * or null when nothing was ever captured for it: an item with nothing else
   * is then removed, so bytes that merely cannot be read now must throw.
   * Throws OfflineError when the connection failed, and an ApiError with the
   * status (code "upload") when storage refused the bytes.
   */
  upload(item: OutboxItem, index: number, onProgress: (fraction: number) => void): Promise<string | null>;
  /** Browser only: true while another tab is still making this recording. */
  recordingElsewhere?(id: string): Promise<boolean>;
  /** Calls `retry` whenever there is a fresh chance of reaching the server. */
  watch(retry: () => void): () => void;
  newId(): string;
}
